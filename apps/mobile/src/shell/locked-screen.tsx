/**
 * What shows while the app lock is engaged (T-911 R10): a cover over everything, with one way out.
 * The cache is already empty and every call is refused until the person unlocks.
 */
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Button, Text, space, useTheme } from '../ui';

export const LOCKED_COPY = {
  title: 'Autopilot is locked',
  unlock: 'Unlock',
  failed: 'That did not unlock the app. Try again.',
} as const;

export function LockedScreen({ onUnlock }: { readonly onUnlock: () => Promise<boolean> }) {
  const { colors } = useTheme();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const unlock = async () => {
    setBusy(true);
    const ok = await onUnlock().catch(() => false);
    setBusy(false);
    setFailed(!ok);
  };
  return (
    <View
      testID="app-locked"
      accessibilityViewIsModal
      style={[styles.cover, { backgroundColor: colors.bg }]}
    >
      <Text accessibilityRole="header">{LOCKED_COPY.title}</Text>
      {failed ? <Text accessibilityLiveRegion="polite">{LOCKED_COPY.failed}</Text> : null}
      <Button disabled={busy} onPress={() => void unlock()}>
        {LOCKED_COPY.unlock}
      </Button>
    </View>
  );
}

const styles = StyleSheet.create({
  cover: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.space3,
    padding: space.space4,
  },
});
