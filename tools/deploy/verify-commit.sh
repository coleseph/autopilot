#!/usr/bin/env bash
# Fails closed unless the commit being deployed is on main and passed CI (T-702, watchdog on #350).
# A sha can name a PR head or a fork commit; this runs before any AWS credential is requested.
#
#   COMMIT      full sha checked out
#   REPOSITORY  owner/name
#   GH_TOKEN    read-only token (checks: read)
set -euo pipefail
: "${COMMIT:?}" "${REPOSITORY:?}" "${GH_TOKEN:?}"

[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] || { echo "not a full commit sha: $COMMIT" >&2; exit 1; }
# No fetch here: both workflow jobs check out with fetch-depth 0, which already brings origin/main, so
# this script needs no network path to the repository. A checkout without it fails closed below.
git rev-parse --verify --quiet refs/remotes/origin/main >/dev/null || {
  echo "refusing: origin/main is not in this checkout (needs fetch-depth: 0)" >&2
  exit 1
}
if ! git merge-base --is-ancestor "$COMMIT" origin/main; then
  echo "refusing: $COMMIT is not on main" >&2
  exit 1
fi
conclusion=$(gh api "repos/$REPOSITORY/commits/$COMMIT/check-runs?per_page=100" \
  --jq '[.check_runs[] | select(.name == "ci-ok")] | sort_by(.completed_at) | last | .conclusion // "none"')
if [ "$conclusion" != "success" ]; then
  echo "refusing: ci-ok on $COMMIT is '$conclusion', not success" >&2
  exit 1
fi
echo "verified: $COMMIT is on main and ci-ok passed"
