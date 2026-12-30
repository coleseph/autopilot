#!/usr/bin/env bash
# T-809: one issue per scheduled workflow. Usage: scheduled-issue.sh <name> <result> [failed step]
# result is the job result: failure opens or updates the issue, success closes it, anything else
# (cancelled, skipped) leaves it alone. Needs GH_TOKEN with issues: write and the run's GITHUB_* env.
set -euo pipefail
name="${1:?name}"
result="${2:?result}"
step="${3:-}"
title="Scheduled run failed: ${name}"
run_url="${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:-}/actions/runs/${GITHUB_RUN_ID:-}"

existing="$(gh issue list --label scheduled-failure --state open --search "${title} in:title" --json number,title --jq "[.[] | select(.title == \"${title}\")][0].number // empty")"

case "$result" in
  failure)
    body="${name} failed${step:+ at the step \"${step}\"}. Run: ${run_url}"
    if [ -n "$existing" ]; then
      gh issue comment "$existing" --body "$body"
    else
      gh label create scheduled-failure --description "A scheduled workflow failed" --color B60205 2> /dev/null || true
      gh issue create --title "$title" --label scheduled-failure --body "$body"
    fi ;;
  success)
    if [ -n "$existing" ]; then
      gh issue close "$existing" --comment "${name} passed again. Run: ${run_url}"
    fi ;;
  *) echo "result ${result}: leaving the issue as it is" ;;
esac
