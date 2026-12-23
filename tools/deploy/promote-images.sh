#!/usr/bin/env bash
# Promotes the images of one commit from the previous environment's registry into this one, by digest
# (T-702 section 9). Nothing is rebuilt: each image is copied with its digest preserved, the copy is
# checked to carry the same digest, and this registry's own scan gate runs again. Prints the digests as
# JSON on stdout, like push-images.sh.
#
#   SRC_ACCOUNT    AWS account id of the previous environment's registry (same region)
#   SRC_IMAGES     JSON of that environment's digests ({api,workers,web,admin,clamav} -> sha256:...)
#   REGISTRY       this environment's registry (docker login not needed; skopeo logs in itself)
#   GIT_SHA        full commit sha, used as the immutable tag
set -euo pipefail

: "${SRC_ACCOUNT:?}" "${SRC_IMAGES:?}" "${REGISTRY:?}" "${GIT_SHA:?}" "${AWS_REGION:?}"
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

[[ "$SRC_ACCOUNT" =~ ^[0-9]{12}$ ]] || { log "SRC_ACCOUNT must be a 12-digit account id"; exit 1; }
SRC_REGISTRY="$SRC_ACCOUNT.dkr.ecr.$AWS_REGION.amazonaws.com"

AUTH_DIR=$(mktemp -d)
trap 'rm -rf "$AUTH_DIR"' EXIT
export REGISTRY_AUTH_FILE="$AUTH_DIR/auth.json"
# Passwords go through stdin, never the command line.
aws ecr get-login-password --region "$AWS_REGION" |
  skopeo login --username AWS --password-stdin "$REGISTRY" >&2
aws ecr get-authorization-token --region "$AWS_REGION" --registry-ids "$SRC_ACCOUNT" \
  --query 'authorizationData[0].authorizationToken' --output text | base64 -d | cut -d: -f2- |
  skopeo login --username AWS --password-stdin "$SRC_REGISTRY" >&2

declare -A DIGESTS
for repo in api workers web admin clamav; do
  src=$(jq -r --arg r "$repo" '.[$r] // empty' <<<"$SRC_IMAGES")
  [[ "$src" =~ ^sha256:[0-9a-f]{64}$ ]] || { log "SRC_IMAGES.$repo must be a sha256 digest"; exit 1; }
  existing=$(digest_of "$repo" "$GIT_SHA")
  if [ -z "$existing" ]; then
    skopeo copy --all --preserve-digests \
      "docker://$SRC_REGISTRY/autopilot/$repo@$src" \
      "docker://$REGISTRY/autopilot/$repo:$GIT_SHA" >&2
    existing=$(digest_of "$repo" "$GIT_SHA")
  fi
  if [ "$existing" != "$src" ]; then
    log "promotion of $repo changed its digest: source $src, here ${existing:-none}"
    exit 1
  fi
  scan_gate "$repo" "$existing"
  DIGESTS[$repo]=$existing
done

jq -n --arg api "${DIGESTS[api]}" --arg workers "${DIGESTS[workers]}" --arg web "${DIGESTS[web]}" \
  --arg admin "${DIGESTS[admin]}" --arg clamav "${DIGESTS[clamav]}" \
  '{api:$api, workers:$workers, web:$web, admin:$admin, clamav:$clamav}'
