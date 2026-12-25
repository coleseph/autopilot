#!/usr/bin/env bash
# Prints done=true when the commit checked out holds exactly the files that a green `ci` run on the merge
# train tested (T-809). The files include ci.yml itself, so that run was as strict as this one. Any
# doubt answers false, and everything runs. Needs GH_TOKEN and GITHUB_REPOSITORY.
# Only runs the queue started count (workflow_dispatch): one for a pull request leaves out the slow tests.
set -uo pipefail
answer=false
if tree=$(git rev-parse 'HEAD^{tree}') &&
  shas=$(gh api "repos/$GITHUB_REPOSITORY/actions/workflows/ci.yml/runs?branch=merge-train&event=workflow_dispatch&status=success&per_page=10" --jq '.workflow_runs[].head_sha'); then
  for sha in $shas; do
    if [ "$(gh api "repos/$GITHUB_REPOSITORY/git/commits/$sha" --jq '.tree.sha')" = "$tree" ]; then
      echo "the train tested these files at $sha" >&2
      answer=true
      break
    fi
  done
fi
echo "done=$answer"
