#!/usr/bin/env bash
# Prints mobile=true when the diff touches apps/mobile or something it imports (T-903). Any doubt
# (no base commit, diff failure) answers true: a mobile build that did not need to run is cheap,
# a skipped one that did is not. Usage: mobile-changed.sh <base-sha>. Empty means the commit where the
# branch left origin/main; on main itself that says nothing, so the answer is true.
set -uo pipefail
base="${1:-}"
if [ -z "$base" ]; then
  base=$(git merge-base origin/main HEAD 2>/dev/null)
  if [ "$base" = "$(git rev-parse HEAD)" ]; then base=""; fi
fi
if [ -z "$base" ] || [ "$base" = "0000000000000000000000000000000000000000" ]; then
  echo "mobile=true"
  exit 0
fi
if ! files=$(git diff --name-only "$base" HEAD 2>/dev/null); then
  echo "mobile=true"
  exit 0
fi
if printf '%s\n' "$files" | grep -qE '^(apps/mobile/|packages/(contracts|core|app-client)/|pnpm-lock\.yaml$|pnpm-workspace\.yaml$|\.dependency-cruiser\.cjs$|\.github/workflows/(ci|slow|mobile-build|mobile-release|mobile-promote)\.yml$|tools/ci/mobile-|tools/mobile-release/)'; then
  echo "mobile=true"
else
  echo "mobile=false"
fi
