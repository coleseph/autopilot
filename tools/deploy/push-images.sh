#!/usr/bin/env bash
# Builds the four service images and the Auto runner image (arm64 runner), mirrors the pinned ClamAV image, pushes each to this
# environment's ECR under an immutable git-sha tag, waits for the registry scan and refuses CRITICAL
# findings, and prints the digests as JSON on stdout (T-702 section 8, steps 1 to 3).
#
#   REGISTRY   <account>.dkr.ecr.<region>.amazonaws.com (docker login done by the caller)
#   GIT_SHA    full commit sha; the tag is `<GIT_SHA>` so the lifecycle rules never match a live image
#
# Idempotent: a tag that already exists is not rebuilt (tags are immutable), its digest is reused.
set -euo pipefail

: "${REGISTRY:?}" "${GIT_SHA:?}" "${AWS_REGION:?}"
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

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
for app in api workers web employer admin runner; do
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

jq -n --arg api "${DIGESTS[api]}" --arg workers "${DIGESTS[workers]}" --arg web "${DIGESTS[web]}" --arg employer "${DIGESTS[employer]}" \
  --arg admin "${DIGESTS[admin]}" --arg clamav "${DIGESTS[clamav]}" --arg runner "${DIGESTS[runner]}" \
  '{api:$api, workers:$workers, web:$web, employer:$employer, admin:$admin, clamav:$clamav, runner:$runner}'
