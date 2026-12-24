#!/usr/bin/env bash
# Runs the base branch's test lock against a pull request (T-809). Env: EVENT, PR_NUMBER, PR_BASE,
# PR_HEAD for pull_request; GROUP_REF, GROUP_BASE, GROUP_HEAD for merge_group; GH_TOKEN.
set -euo pipefail
case "${EVENT:?}" in
  pull_request)
    number="$PR_NUMBER" base="$PR_BASE" head="$PR_HEAD" ;;
  merge_group)
    # refs/heads/gh-readonly-queue/main/pr-123-<sha>: each entry is one pull request on its base.
    [[ "$GROUP_REF" =~ /pr-([0-9]+)- ]] || { echo "no pull request in $GROUP_REF" >&2; exit 1; }
    number="${BASH_REMATCH[1]}" base="$GROUP_BASE" head="$GROUP_HEAD" ;;
  *)
    echo "test lock: nothing to judge on $EVENT"
    exit 0 ;;
esac
script=tools/merge/test-lock.ts
copy="$PWD"
if [ -n "$(git ls-tree --name-only "$base" -- "$script")" ]; then
  # Inside the checkout, so the copy finds node_modules.
  copy="$PWD/.lock-base"
  git worktree add --quiet --detach "$copy" "$base"
fi
node --experimental-strip-types --no-warnings "$copy/$script" --base "$base" --head "$head" --pr "$number"
