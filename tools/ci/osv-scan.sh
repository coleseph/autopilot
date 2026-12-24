#!/usr/bin/env bash
# Runs osv-scanner and writes its JSON report. Exit 1 means advisories were found, which osv-sla.ts
# judges by age; any other non-zero exit means the scan did not happen and must fail the step.
# Usage: osv-scan.sh <report.json>
set -euo pipefail
report="${1:?report path}"
status=0
osv-scanner scan source --lockfile pnpm-lock.yaml --config osv-scanner.toml --format json --output "$report" || status=$?
if [ "$status" -gt 1 ]; then
  echo "osv-scanner failed with exit $status; nothing was checked" >&2
  exit "$status"
fi
[ -s "$report" ] || { echo "osv-scanner wrote no report" >&2; exit 1; }
