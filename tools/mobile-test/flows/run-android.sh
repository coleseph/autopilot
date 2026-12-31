#!/usr/bin/env bash
# Runs every Maestro flow against the connected emulator (T-908 layer L4). The emulator-runner
# action calls this with the AVD up. Each flow runs once: there is no retry, and a failure keeps the
# video, the device log and the fake API's record under out/ for the workflow to upload.
set -euo pipefail

CONTROL="http://127.0.0.1:${FAKE_CONTROL_PORT:-4311}"
FLOWS="apps/mobile/e2e/flows"
OUT="out"
mkdir -p "$OUT/videos" "$OUT/junit"

# The emulator's own launcher can hang while it boots. Its "isn't responding" dialog then covers the
# app in every flow. Android closes what hung instead of asking; the app itself, if it hangs or
# crashes, is closed too, so its flow still fails and the device log below names it.
adb shell settings put global hide_error_dialogs 1
adb install -r apk/*.apk
# The e2e build claims the fake host without verification (T-915); this marks it as the user's
# choice for the app, so an opened link goes to the app and not to a chooser. Android 12 and later.
if ! adb shell pm set-app-links-user-selection --user 0 --package com.autopilotjobs.app.e2e true 10.0.2.2; then
  echo "note: could not pre-select the app for 10.0.2.2; the links flow may show a chooser"
fi

# The scenario each flow runs under (insights.empty unless the flow needs another).
scenario_for() {
  case "$1" in
    insights) echo "insights.dismiss" ;;
    insights-accept) echo "insights.accept" ;;
    experience) echo "experience.verify" ;;
    links) echo "experience.basic" ;;
    today) echo "today.answer" ;;
    copy-sheet) echo "copysheet.basic" ;;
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
if [ "$status" -ne 0 ]; then
  # The uploaded artifacts hold everything; this puts the app's own errors in the job log too.
  echo "== app errors from the device log"
  grep -E "ANR in |AndroidRuntime|FATAL|ReactNativeJS|ReactNative:|Unable to load script" "$OUT/logcat.txt" | tail -60 || echo "(none)"
fi
curl -fsS "$CONTROL/calls" > "$OUT/fake-api-calls.json"
curl -fsS "$CONTROL/violations" > "$OUT/fake-api-violations.json"
if [ "$status" -ne 0 ]; then
  # What the fake API saw (method, contract, status only) and which test ids and texts were on screen at the end.
  echo "== fake API calls"
  cat "$OUT/fake-api-calls.json" || true
  echo
  echo "== fake API violations"
  cat "$OUT/fake-api-violations.json" || true
  echo
  echo "== test ids and texts on screen"
  adb exec-out uiautomator dump /dev/tty 2> /dev/null | grep -oE '(resource-id|text)="[^"]+"' | sort -u || echo "(none)"
fi
exit "$status"
