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
git fetch --quiet origin main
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
