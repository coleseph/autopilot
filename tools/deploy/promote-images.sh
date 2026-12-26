#!/usr/bin/env bash
# Promotes the images of one commit from the previous environment's registry into this one, by digest
# (T-702 section 9). Nothing is rebuilt: each image is copied with its digest preserved, the copy is
# checked to carry the same digest, and this registry's own scan gate runs again. Prints the digests as
# JSON on stdout, like push-images.sh.
#
#   SRC_ACCOUNT    AWS account id of the previous environment's registry (same region)
#   SRC_IMAGES     JSON of that environment's digests ({api,workers,web,employer,admin,clamav,runner} -> sha256:...)
#   REGISTRY       this environment's registry (docker login not needed; skopeo logs in itself)
#   GIT_SHA        full commit sha, used as the immutable tag
#   ATTEST_REPO    owner/name of the repository whose workflow signed the images (CO-23)
#   ATTEST_RUN_SHA github.sha of this workflow run: the provenance records the run's sha, which is main's
#                  tip at dispatch and not GIT_SHA when an older commit is redeployed
#   GH_TOKEN       token for `gh attestation verify` (attestations: read)
#
# Before anything is copied, every image this repository built (api, workers, web, employer, admin, runner) must carry a
# build provenance attestation signed by this repository's deploy workflow on main for this run
# (`gh attestation verify`). Any failure, or a missing `gh`, stops the promotion with nothing copied.
# clamav is a pinned third-party mirror (deploy/clamav.ref), so it has no attestation to check.
set -euo pipefail

: "${SRC_ACCOUNT:?}" "${SRC_IMAGES:?}" "${REGISTRY:?}" "${GIT_SHA:?}" "${AWS_REGION:?}"
: "${ATTEST_REPO:?}" "${ATTEST_RUN_SHA:?}" "${GH_TOKEN:?}"
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

[[ "$SRC_ACCOUNT" =~ ^[0-9]{12}$ ]] || { log "SRC_ACCOUNT must be a 12-digit account id"; exit 1; }
SRC_REGISTRY="$SRC_ACCOUNT.dkr.ecr.$AWS_REGION.amazonaws.com"

AUTH_DIR=$(mktemp -d)
trap 'rm -rf "$AUTH_DIR"' EXIT
# One file in docker's config format: skopeo logs in to it and `gh attestation verify oci://` reads it.
export REGISTRY_AUTH_FILE="$AUTH_DIR/config.json"
export DOCKER_CONFIG="$AUTH_DIR"
# Passwords go through stdin, never the command line.
aws ecr get-login-password --region "$AWS_REGION" |
  skopeo login --username AWS --password-stdin "$REGISTRY" >&2
aws ecr get-authorization-token --region "$AWS_REGION" --registry-ids "$SRC_ACCOUNT" \
  --query 'authorizationData[0].authorizationToken' --output text | base64 -d | cut -d: -f2- |
  skopeo login --username AWS --password-stdin "$SRC_REGISTRY" >&2

command -v gh >/dev/null || { log "gh is required to verify provenance; nothing was promoted"; exit 1; }

# Verify first, copy after: a bad image never reaches this registry.
for repo in api workers web employer admin runner; do
  src=$(jq -r --arg r "$repo" '.[$r] // empty' <<<"$SRC_IMAGES")
  [[ "$src" =~ ^sha256:[0-9a-f]{64}$ ]] || { log "SRC_IMAGES.$repo must be a sha256 digest"; exit 1; }
  if ! gh attestation verify "oci://$SRC_REGISTRY/autopilot/$repo@$src" --repo "$ATTEST_REPO" \
    --signer-workflow "$ATTEST_REPO/.github/workflows/deploy.yml" \
    --source-ref refs/heads/main --source-digest "$ATTEST_RUN_SHA" >&2; then
    log "refusing $repo $src: no valid provenance attestation from the deploy workflow on main for run $ATTEST_RUN_SHA"
    exit 1
  fi
done

declare -A DIGESTS
for repo in api workers web employer admin clamav runner; do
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

jq -n --arg api "${DIGESTS[api]}" --arg workers "${DIGESTS[workers]}" --arg web "${DIGESTS[web]}" --arg employer "${DIGESTS[employer]}" \
  --arg admin "${DIGESTS[admin]}" --arg clamav "${DIGESTS[clamav]}" --arg runner "${DIGESTS[runner]}" \
  '{api:$api, workers:$workers, web:$web, employer:$employer, admin:$admin, clamav:$clamav, runner:$runner}'
