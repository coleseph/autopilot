#!/usr/bin/env bash
# T-893 AC 4: GitHub runs Dependabot itself, and a failed run shows nowhere a person looks: every npm
# run failed for weeks. This reads the latest finished run per ecosystem and keeps one issue for each
# (tools/ci/scheduled-issue.sh: a failure opens or updates it, a success closes it).
# Needs GH_TOKEN with actions: read and issues: write, and GITHUB_REPOSITORY.
set -euo pipefail
repo="${GITHUB_REPOSITORY:?}"
here="$(dirname "${BASH_SOURCE[0]}")"
runs="$(gh api "repos/${repo}/actions/runs?event=dynamic&per_page=100" --jq '.workflow_runs')"

for ecosystem in npm_and_yarn github_actions; do
  result="$(jq -r --arg prefix "${ecosystem} in " \
    '[.[] | select((.name | startswith($prefix)) and (.conclusion == "success" or .conclusion == "failure"))]
     | sort_by(.created_at) | last | .conclusion // empty' <<<"$runs")"
  if [ -z "$result" ]; then
    echo "no finished ${ecosystem} run in the last 100 dynamic runs"
    continue
  fi
  bash "${here}/scheduled-issue.sh" "Dependabot ${ecosystem}" "$result"
done
