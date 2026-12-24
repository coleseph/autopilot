#!/usr/bin/env bash
# T-814 AC 4: one open issue for order-dependent or failing tests from the nightly shuffled runs.
# Usage: flake-issue.sh <status> <issue.md>. status is tools/flake/report.ts's exit code: 1 opens
# the issue (or comments on the open one) with the body naming each test and its seeds, 0 closes
# it, anything else leaves it alone. Needs GH_TOKEN with issues: write and the run's GITHUB_* env.
set -euo pipefail
status="${1:?status}"
body_file="${2:?issue.md}"
title="Order-dependent or failing tests (nightly shuffled runs)"
run_url="${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:-}/actions/runs/${GITHUB_RUN_ID:-}"

existing="$(gh issue list --label flaky-test --state open --search "${title} in:title" --json number,title --jq "[.[] | select(.title == \"${title}\")][0].number // empty")"

case "$status" in
  1)
    body="$(cat "$body_file")"$'\n\n'"Run: ${run_url}"
    if [ -n "$existing" ]; then
      gh issue comment "$existing" --body "$body"
    else
      gh label create flaky-test --description "Order dependent or failing in the nightly shuffled runs" --color FBCA04 2> /dev/null || true
      gh issue create --title "$title" --label flaky-test --body "$body"
    fi ;;
  0)
    if [ -n "$existing" ]; then
      gh issue close "$existing" --comment "Every test passed in every shuffled run. Run: ${run_url}"
    fi ;;
  *) echo "status ${status}: leaving the issue as it is" ;;
esac
