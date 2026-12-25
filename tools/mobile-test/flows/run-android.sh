#!/usr/bin/env bash
# Runs every Maestro flow against the connected emulator (T-908 layer L4). The emulator-runner
# action calls this with the AVD up. Each flow runs once: there is no retry, and a failure keeps the
# video, the device log and the fake API's record under out/ for the workflow to upload.
set -euo pipefail

CONTROL="http://127.0.0.1:${FAKE_CONTROL_PORT:-4311}"
FLOWS="apps/mobile/e2e/flows"
OUT="out"
mkdir -p "$OUT/videos" "$OUT/junit"

adb install -r apk/*.apk

# The scenario each flow runs under (insights.empty unless the flow needs another).
scenario_for() {
  case "$1" in
    insights) echo "insights.dismiss" ;;
    *) echo "${SCENARIO:-insights.empty}" ;;
  esac
}

status=0
for flow in "$FLOWS"/*.yaml; do
  name="$(basename "$flow" .yaml)"
  case "$name" in setup | teardown) continue ;; esac
  echo "== flow $name"
  if ! maestro test "$flow" \
    -e CONTROL="$CONTROL" -e SCENARIO="$(scenario_for "$name")" -e FLOW="$name" \
    --format junit --output "$OUT/junit/$name.xml" \
    --test-output-dir "$OUT/videos/$name"; then
    status=1
  fi
done

adb logcat -d > "$OUT/logcat.txt"
curl -fsS "$CONTROL/calls" > "$OUT/fake-api-calls.json"
curl -fsS "$CONTROL/violations" > "$OUT/fake-api-violations.json"
exit "$status"
