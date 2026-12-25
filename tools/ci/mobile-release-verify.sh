#!/usr/bin/env bash
# The verify job of mobile-release.yml (T-939 design D1, D2). Proves a tag may be released, and
# prints the store version and build number (KEY=value lines for $GITHUB_OUTPUT). It fails closed:
# any check that cannot be made counts as failed.
#
#   mobile-release-verify.sh <tag> <sha>     a real release; needs REPO and GH_TOKEN for gh
#   mobile-release-verify.sh --dry-run       the synthetic release 0.0.0+1, no tag checks
#
# A real release must be an annotated tag `mobile-v<semver>+<n>` that points at <sha>, <sha> must be
# on origin/main, and the `ci-ok` check run on <sha> must have concluded success.
set -euo pipefail
here=$(cd "$(dirname "$0")/../.." && pwd)
release_env() {
  node --experimental-strip-types --no-warnings "$here/apps/mobile/scripts/release-env.ts" "$1"
}
fail() {
  echo "mobile-release-verify: $*" >&2
  exit 1
}

if [ "${1:-}" = "--dry-run" ]; then
  release_env 'mobile-v0.0.0+1'
  exit 0
fi

tag="${1:-}"
sha="${2:-}"
[ -n "$tag" ] && [ -n "$sha" ] || fail "usage: mobile-release-verify.sh <tag> <sha>"
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || fail "the commit must be a full sha"
out=$(release_env "$tag") || fail "$tag is not a release tag"

[ "$(git cat-file -t "refs/tags/$tag" 2>/dev/null)" = "tag" ] ||
  fail "$tag is not an annotated tag"
[ "$(git rev-parse "refs/tags/$tag^{commit}" 2>/dev/null)" = "$sha" ] ||
  fail "$tag does not point at $sha"
git merge-base --is-ancestor "$sha" origin/main 2>/dev/null ||
  fail "$sha is not on origin/main"

[ -n "${REPO:-}" ] || fail "REPO is not set"
# Only the ci-ok that GitHub Actions ran counts: any App with checks:write can create a check run
# with the same name, so the name alone proves nothing.
runs=$(gh api "repos/$REPO/commits/$sha/check-runs?check_name=ci-ok&per_page=100") ||
  fail "could not read the ci-ok check on $sha"
ok=$(printf '%s' "$runs" | jq -e '[.check_runs[]
    | select(.name == "ci-ok" and .app.slug == "github-actions" and .conclusion == "success")]
  | length' 2>/dev/null) || fail "could not read the ci-ok check on $sha"
[[ "$ok" =~ ^[0-9]+$ ]] && [ "$ok" -ge 1 ] || fail "ci-ok did not succeed on $sha"

printf '%s\n' "$out"
