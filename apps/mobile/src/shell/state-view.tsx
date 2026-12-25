import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import type { FailureReason } from '@autopilot/app-client';
import { referenceOf } from '../data/copy';
import { fontSize, minTarget, space, useTheme } from '../ui';

/** The six states every screen shows when it has no happy path (T-912 D10). A closed set. */
export type StateKind =
  'loading' | 'empty' | 'error' | 'offline' | 'rate_limited' | 'update_needed';

const COPY: Record<Exclude<StateKind, 'empty' | 'loading'>, { title: string; body: string }> = {
  error: {
    title: 'Something went wrong',
    body: 'Try again. If it keeps happening, tell support the reference below.',
  },
  offline: {
    title: 'You are offline',
    body: 'Showing what we saved. Changes are turned off until you reconnect.',
  },
  rate_limited: { title: 'Too many requests', body: 'Wait a moment, then try again.' },
  update_needed: {
    title: 'Update needed',
    body: 'This version of Autopilot is too old to keep working. Update it from the store to continue.',
  },
};

/**
 * The one place a failure becomes a state (T-912 D10). `signed_out` is not a screen state: the
 * session gate takes it, so this returns null. Anything the server did answer, a 503 included, is an
 * `error`; only a call with no response at all is `offline`.
 */
export function stateKindFor(reason: FailureReason, offline: boolean): StateKind | null {
  if (reason === 'signed_out') return null;
  if (offline) return 'offline';
  if (reason === 'limit_reached') return 'rate_limited';
  return 'error';
}

export interface StateViewProps {
  readonly kind: StateKind;
  /** `empty` only: the section's own words. */
  readonly title?: string;
  readonly description?: string;
  /** `error` only: the trace id of the failed call. Shown as its first 8 characters. */
  readonly traceId?: string;
  /** Shows the Try again button. Reads never retry on their own. */
  readonly onRetry?: () => void;
}

export function StateView({ kind, title, description, traceId, onRetry }: StateViewProps) {
  const { colors } = useTheme();
  if (kind === 'loading') {
    return (
      <View style={styles.root} accessibilityLiveRegion="polite">
        <ActivityIndicator accessibilityLabel="Loading" color={colors.primary} />
      </View>
    );
  }
  const fixed = kind === 'empty' ? null : COPY[kind];
  const heading = fixed?.title ?? title ?? '';
  const body = fixed?.body ?? description ?? '';
  const retry = kind === 'update_needed' || kind === 'empty' ? undefined : onRetry;
  return (
    <View style={styles.root} accessibilityLiveRegion="polite">
      <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
        {heading}
      </Text>
      <Text style={[styles.body, { color: colors.textMuted }]}>{body}</Text>
      {kind === 'error' && traceId !== undefined ? (
        <Text style={[styles.reference, { color: colors.textMuted }]}>
          Reference: {referenceOf(traceId)}
        </Text>
      ) : null}
      {retry === undefined ? null : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Try again"
          onPress={retry}
          style={[styles.button, { backgroundColor: colors.primary }]}
        >
          <Text style={{ color: colors.onPrimary, fontSize: fontSize.textMd }}>Try again</Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.space4,
    gap: space.space2,
  },
  title: { fontSize: fontSize.textXl, fontWeight: '600', textAlign: 'center' },
  body: { fontSize: fontSize.textMd, textAlign: 'center' },
  reference: { fontSize: fontSize.textSm },
  button: {
    minHeight: minTarget(),
    minWidth: minTarget(),
    paddingHorizontal: space.space4,
    justifyContent: 'center',
    borderRadius: 8,
  },
});
