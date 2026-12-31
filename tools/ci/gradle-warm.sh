#!/usr/bin/env bash
# Resolve the Android build's plugins and dependencies before building, retrying only that
# network step: one Gradle plugin-portal miss (foojay-resolver-convention, 12-26) must not stop
# main's queue. Run from the Gradle project directory. The build itself still runs once.
#
# The portal's misses last minutes: on 12-31 it answered "not found" to three tries within a minute
# (#905, run 52912679262). So the waits grow, to about seven minutes in all.
# Dropping the foojay plugin would not help: React Native's build takes ktfmt from the portal too.
set -euo pipefail
unit="${GRADLE_WARM_PAUSE:-20}"
waits=(1 3 6 11)
for try in 1 2 3 4 5; do
  if ./gradlew --no-daemon --stacktrace help; then exit 0; fi
  echo "gradle-warm: resolution failed (try ${try} of 5)" >&2
  if [ "$try" -lt 5 ]; then sleep "$((unit * waits[try - 1]))"; fi
done
exit 1
