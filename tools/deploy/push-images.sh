#!/usr/bin/env bash
# Builds the four service images (arm64 runner), mirrors the pinned ClamAV image, pushes each to this
# environment's ECR under an immutable git-sha tag, waits for the registry scan and refuses CRITICAL
# findings, and prints the digests as JSON on stdout (T-702 section 8, steps 1 to 3).
#
#   REGISTRY   <account>.dkr.ecr.<region>.amazonaws.com (docker login done by the caller)
#   GIT_SHA    full commit sha; the tag is `<GIT_SHA>` so the lifecycle rules never match a live image
#
# Idempotent: a tag that already exists is not rebuilt (tags are immutable), its digest is reused.
set -euo pipefail

: "${REGISTRY:?}" "${GIT_SHA:?}" "${AWS_REGION:?}"
log() { printf '%s\n' "$*" >&2; }

digest_of() { # repository tag -> sha256:... or empty
  aws ecr describe-images --repository-name "autopilot/$1" --image-ids "imageTag=$2" \
    --query 'imageDetails[0].imageDigest' --output text 2>/dev/null | grep -E '^sha256:[0-9a-f]{64}$' || true
}

scan_gate() { # repository digest
  aws ecr wait image-scan-complete --repository-name "autopilot/$1" --image-id "imageDigest=$2"
  local counts critical high
  counts=$(aws ecr describe-image-scan-findings --repository-name "autopilot/$1" \
    --image-id "imageDigest=$2" --query 'imageScanFindings.findingSeverityCounts' --output json)
  critical=$(jq -r '.CRITICAL // 0' <<<"$counts")
  high=$(jq -r '.HIGH // 0' <<<"$counts")
  log "scan $1: critical=$critical high=$high"
  if [ "$critical" != "0" ]; then
    log "refusing $1: $critical CRITICAL finding(s) in the registry scan"
    exit 1
  fi
}

push() { # repository local-image
  local repo=$1 image=$2 existing
  existing=$(digest_of "$repo" "$GIT_SHA")
  if [ -z "$existing" ]; then
    docker tag "$image" "$REGISTRY/autopilot/$repo:$GIT_SHA"
    docker push --quiet "$REGISTRY/autopilot/$repo:$GIT_SHA" >&2
    existing=$(digest_of "$repo" "$GIT_SHA")
  fi
  [ -n "$existing" ] || { log "no digest for $repo after push"; exit 1; }
  scan_gate "$repo" "$existing"
  printf '%s' "$existing"
}

declare -A DIGESTS
for app in api workers web admin; do
  if [ -z "$(digest_of "$app" "$GIT_SHA")" ]; then
    docker build --build-arg "GIT_SHA=$GIT_SHA" -f "deploy/images/$app.Dockerfile" -t "autopilot-$app:deploy" . >&2
    tools/build/image-check.sh "autopilot-$app:deploy" "$app" >&2
  fi
  DIGESTS[$app]=$(push "$app" "autopilot-$app:deploy")
done

# ClamAV: pulled by digest (so the content is what the file says), pushed under the same sha tag.
ref=$(grep -vE '^\s*(#|$)' deploy/clamav.ref | head -n1)
if [ -z "$(digest_of clamav "$GIT_SHA")" ]; then
  docker pull --quiet --platform linux/amd64 "$ref" >&2
fi
DIGESTS[clamav]=$(push clamav "$ref")

jq -n --arg api "${DIGESTS[api]}" --arg workers "${DIGESTS[workers]}" --arg web "${DIGESTS[web]}" \
  --arg admin "${DIGESTS[admin]}" --arg clamav "${DIGESTS[clamav]}" \
  '{api:$api, workers:$workers, web:$web, admin:$admin, clamav:$clamav}'
