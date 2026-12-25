import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { WriteState } from '../data';
import { OFFLINE_WRITE, UNKNOWN_OUTCOME } from '../data/copy';
import { fontSize, minTarget, space, useTheme } from '../ui';
import { formatAge } from './age';

/** Shown above cached data while the app is offline (T-912 AC 2): the data is old, and how old. */
export function OldDataBanner({
  fetchedAt,
  now,
  onRetry,
}: {
  readonly fetchedAt: number;
  readonly now: number;
  /** The way out of offline: a probe read. Without it the banner is information only. */
  readonly onRetry?: () => void;
}) {
  const { colors } = useTheme();
  return (
    <View
      style={[styles.banner, { backgroundColor: colors.toneWarningBg }]}
      accessibilityLiveRegion="polite"
    >
      <Text style={{ color: colors.toneWarningFg, fontSize: fontSize.textSm }}>
        Old data, updated {formatAge(now - fetchedAt)}
      </Text>
      {onRetry === undefined ? null : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Try again"
          onPress={onRetry}
          style={styles.retry}
        >
          <Text style={{ color: colors.toneWarningFg, fontSize: fontSize.textSm }}>Try again</Text>
        </Pressable>
      )}
    </View>
  );
}

/**
 * The explanation under a write control (T-912 AC 2, section 5 point 3). Nothing for an idle, pending
 * or successful write; fixed words for a blocked one and for one whose outcome is unknown.
 */
export function WriteNote({ state }: { readonly state: WriteState }) {
  const { colors } = useTheme();
  let text: string | null = null;
  if (state.status === 'blocked') text = OFFLINE_WRITE;
  else if (state.status === 'failed' && state.unknownOutcome) text = UNKNOWN_OUTCOME;
  if (text === null) return null;
  return (
    <Text
      accessibilityLiveRegion="polite"
      style={{ color: colors.textMuted, fontSize: fontSize.textSm }}
    >
      {text}
    </Text>
  );
}

const styles = StyleSheet.create({
  retry: { minHeight: minTarget(), justifyContent: 'center' },
  banner: { paddingHorizontal: space.space3, paddingVertical: space.space2 },
});
