#!/usr/bin/env bash
# MD-07 / T-939 D12: a store build never takes over-the-air JavaScript updates. Fails when the
# generated native project turns expo-updates on or names an update URL.
#   mobile-no-ota.sh <generated native dir>    (apps/mobile/android or apps/mobile/ios)
set -euo pipefail
dir="${1:?usage: mobile-no-ota.sh <dir>}"
[ -d "$dir" ] || { echo "mobile-no-ota: $dir is not a directory" >&2; exit 1; }
bad=0
# An update URL, in any manifest, plist or properties file.
if grep -rIl -E 'EXPO_UPDATE_URL|EXUpdatesURL|updates\.url' --include='*.xml' --include='*.plist' --include='*.properties' --include='*.json' "$dir"; then
  echo "mobile-no-ota: an update URL is configured" >&2
  bad=1
fi
# expo-updates switched on (Android meta-data, iOS Expo.plist).
if grep -rIl -E 'expo\.modules\.updates\.ENABLED"[^>]*android:value="true"' --include='*.xml' "$dir"; then
  echo "mobile-no-ota: expo-updates is enabled in the Android manifest" >&2
  bad=1
fi
for plist in $(find "$dir" -name 'Expo.plist' 2>/dev/null); do
  if tr -d '\n\t ' <"$plist" | grep -q '<key>EXUpdatesEnabled</key><true/>'; then
    echo "mobile-no-ota: expo-updates is enabled in $plist" >&2
    bad=1
  fi
done
exit "$bad"
