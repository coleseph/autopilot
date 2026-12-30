#!/usr/bin/env bash
# Resolve the Android build's plugins and dependencies before building, retrying only that
# network step: one Gradle plugin-portal miss (foojay-resolver-convention, 12-26) must not stop
# main's queue. Run from the Gradle project directory. The build itself still runs once.
set -euo pipefail
pause="${GRADLE_WARM_PAUSE:-20}"
for try in 1 2 3; do
  if ./gradlew --no-daemon --stacktrace help; then exit 0; fi
  echo "gradle-warm: resolution failed (try ${try} of 3)" >&2
  if [ "$try" -lt 3 ]; then sleep "$pause"; fi
done
exit 1
