#!/usr/bin/env bash
# T-939 D13: native dependency locks. The prebuild output is never committed (Expo CNG), so its lock
# files are kept in apps/mobile/native and copied into each generated project:
#   apply   ios <ios dir>       copy Podfile.lock in; the caller then runs `pod install --deployment`,
#                               which fails when the Podfile asks for anything the lock does not hold.
#   apply   android <android dir>  copy Gradle's verification-metadata.xml into gradle/; every
#                               dependency must then match its recorded SHA-256 or the build fails.
#   collect ios|android <dir> <out dir>  copy a freshly generated lock out (the refresh workflow).
# A missing lock fails: a store build never resolves native dependencies unchecked.
set -euo pipefail
mode="${1:?usage: mobile-native-locks.sh apply|collect ios|android <dir> [out dir]}"
platform="${2:?platform}"
dir="${3:?project dir}"
locks="$(cd "$(dirname "$0")/../.." && pwd)/apps/mobile/native"
case "$platform" in
  ios) name=Podfile.lock; inner=. ;;
  android) name=verification-metadata.xml; inner=gradle ;;
  *) echo "mobile-native-locks: unknown platform $platform" >&2; exit 1 ;;
esac
# Every pinned (component, artifact, sha256) of a Gradle verification file, one per line, sorted.
pins() {
  awk '/<component /{ match($0, /group="[^"]*" name="[^"]*" version="[^"]*"/); c = substr($0, RSTART, RLENGTH) }
       /<artifact /{ match($0, /name="[^"]*"/); a = substr($0, RSTART, RLENGTH) }
       /<sha256 /{ match($0, /value="[^"]*"/); print c " " a " " substr($0, RSTART, RLENGTH) }' "$1" | LC_ALL=C sort -u
}
[ -d "$dir" ] || { echo "mobile-native-locks: no generated project at $dir" >&2; exit 1; }
case "$mode" in
  apply)
    [ -s "$locks/$name" ] || {
      echo "mobile-native-locks: apps/mobile/native/$name is missing; run the mobile-native-locks workflow and commit its output" >&2
      exit 1
    }
    mkdir -p "$dir/$inner"
    cp "$locks/$name" "$dir/$inner/$name"
    echo "mobile-native-locks: applied $name" ;;
  collect)
    out="${4:?out dir}"
    [ -s "$dir/$inner/$name" ] || { echo "mobile-native-locks: the build wrote no $name" >&2; exit 1; }
    mkdir -p "$out"
    cp "$dir/$inner/$name" "$out/$name"
    if cmp -s "$out/$name" "$locks/$name"; then
      echo "drift=false"
    elif [ "$platform" = android ] && [ -s "$locks/$name" ] && [ -n "$(pins "$out/$name")" ] && [ -z "$(comm -23 <(pins "$out/$name") <(pins "$locks/$name"))" ]; then
      # Gradle writes only what this run downloaded, so a resolve that skipped an artifact the lock
      # already pins is not drift; a new artifact or another hash for a known one is, and so is a
      # file with no pin at all (it proves nothing about the lock).
      echo "drift=false"
    else
      echo "drift=true"
    fi ;;
  *) echo "mobile-native-locks: unknown mode $mode" >&2; exit 1 ;;
esac
