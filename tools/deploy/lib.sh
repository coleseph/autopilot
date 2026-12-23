#!/usr/bin/env bash
# Shared by push-images.sh and promote-images.sh: registry lookups and the scan gate (T-702 section 8).
# Sourced, not run. Needs AWS_REGION and credentials for the registry being checked.
log() { printf '%s\n' "$*" >&2; }

digest_of() { # repository tag -> sha256:... or empty
  aws ecr describe-images --repository-name "autopilot/$1" --image-ids "imageTag=$2" \
    --query 'imageDetails[0].imageDigest' --output text 2>/dev/null | grep -E '^sha256:[0-9a-f]{64}$' || true
}

scan_gate() { # repository digest
  aws ecr wait image-scan-complete --repository-name "autopilot/$1" --image-id "imageDigest=$2"
  local counts critical high
  counts=$(aws ecr describe-image-scan-findings --repository-name "autopilot/$1" \
    --image-id "imageDigest=$2" --query 'imageScanFindings.findingSeverityCounts' --output json)
  critical=$(jq -r '.CRITICAL // 0' <<<"$counts")
  high=$(jq -r '.HIGH // 0' <<<"$counts")
  log "scan $1: critical=$critical high=$high"
  if [ "$critical" != "0" ]; then
    log "refusing $1: $critical CRITICAL finding(s) in the registry scan"
    exit 1
  fi
}

