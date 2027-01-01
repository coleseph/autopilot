#!/usr/bin/env bash
# Decides whether this `ci` run may leave out the jobs that its change cannot affect (T-887). Prints
# light=true, light=false, or ask=true when only tools/merge/took-main.ts can tell. Any doubt answers false,
# and everything runs.
#   light.sh pull <base>          a pull request, checked out as merged into <base>
#   light.sh main                 a push to main
#   light.sh took-main <base> <head>   the same pull request, with <base> checked out and installed
# On a pull request ci.yml runs main's copy of this file, so a pull request cannot shorten its own run.
# light means one of two things:
#   - it changes design documents only (docs/design/*.md), which no code and no test reads;
#   - the same change passed before and the branch only took main since. The queue lands such a pull request
#     only on the merge train, which runs everything. The queue reads from the run whether it was whole.
# took-main also prints handed=true when the queue itself made that commit from a train that passed
# (tools/merge/handed-over.ts). Then the type check and the lint run are left out as well.
set -uo pipefail

# Whether <from>..<to> changes design documents and nothing else.
design_only() {
  local files
  files=$(git diff --name-only --no-renames "$1" "$2" 2>/dev/null) || return 1
  [ -n "$files" ] && ! grep -qvE '^docs/design/[^/]+\.md$' <<< "$files"
}
# The commits on which a whole `ci` run passed, or one that this script let off.
passed_on() { gh api "repos/$GITHUB_REPOSITORY/actions/workflows/ci.yml/runs?branch=$1&status=success&per_page=20" --jq '.workflow_runs[] | select(.event != "pull_request") | .head_sha'; }

case "${1:-}" in
  pull)
    if design_only "$2" HEAD; then
      echo "light=true"
    elif [ -n "$(git rev-list --first-parent --merges "$2..HEAD^2" 2>/dev/null)" ]; then
      echo "ask=true"
    else
      echo "light=false"
    fi
    ;;
  main)
    # Design documents that landed on top of a commit whose files passed.
    if ! green=$(passed_on main) || ! trains=$(passed_on merge-train); then
      echo "light=false"
      exit 0
    fi
    for back in 1 2 3 4 5; do
      design_only "HEAD~$back" HEAD || break
      sha=$(git rev-parse "HEAD~$back")
      if grep -qx "$sha" <<< "$green"; then
        echo "light=true"
        exit 0
      fi
      for train in $trains; do
        if [ "$(gh api "repos/$GITHUB_REPOSITORY/git/commits/$train" --jq '.tree.sha')" = "$(git rev-parse "$sha^{tree}")" ]; then
          echo "light=true"
          exit 0
        fi
      done
    done
    echo "light=false"
    ;;
  took-main)
    script=tools/merge/took-main.ts
    if [ "$(git rev-parse HEAD)" = "$2" ] && [ -f "$script" ] &&
      answer=$(node --experimental-strip-types --no-warnings "$script" --base "$2" --head "$3"); then
      echo "$answer"
      # A second question, about such a branch only: did the queue put it there from a train that passed?
      if [ "$answer" = "light=true" ]; then
        node --experimental-strip-types --no-warnings tools/merge/handed-over.ts --base "$2" --head "$3" || echo "handed=false"
      fi
    else
      echo "light=false"
    fi
    ;;
  *)
    echo "light=false"
    ;;
esac
