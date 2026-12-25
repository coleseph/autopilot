/**
 * A minimal Insights screen (T-908 section 8): the example that takes one screen through all four
 * test layers. Every sentence comes from `@autopilot/app-client/insights`; nothing here computes a
 * statistic. The owning item (T-916 or whichever takes Insights) finishes it.
 */
import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  INSIGHT_FAILURE_TEXT,
  INSIGHT_NOTICES,
  actionSentence,
  confidenceLine,
  decideInsight,
  evidenceLine,
  headline,
  isOpen,
  loadInsights,
  progressLine,
  type InsightsResponse,
} from '@autopilot/app-client/insights';
import type { Call, FailureReason } from '@autopilot/app-client';
import type { InsightView } from '@autopilot/contracts';

type State =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly reason: FailureReason }
  | { readonly status: 'loaded'; readonly data: InsightsResponse; readonly notice?: string };

function useInsights(call: Call | null) {
  const [state, setState] = useState<State>({ status: 'loading' });

  useEffect(() => {
    let live = true;
    if (call === null) {
      setState({ status: 'failed', reason: 'signed_out' });
      return;
    }
    void loadInsights(call).then((out) => {
      if (!live) return;
      setState(
        out.ok ? { status: 'loaded', data: out.value } : { status: 'failed', reason: out.reason },
      );
    });
    return () => {
      live = false;
    };
  }, [call]);

  const dismiss = useCallback(
    async (id: string) => {
      if (call === null || state.status !== 'loaded') return;
      const out = await decideInsight(call, id, 'dismiss');
      if (!out.ok) {
        setState({ status: 'failed', reason: out.reason });
        return;
      }
      const items = state.data.items.map((i) =>
        i.id === id ? { ...i, status: 'dismissed' as const } : i,
      );
      setState({
        status: 'loaded',
        data: { ...state.data, items },
        notice: INSIGHT_NOTICES.dismissed,
      });
    },
    [call, state],
  );
  return { state, dismiss };
}

function CardView({
  insight,
  index,
  onDismiss,
}: {
  readonly insight: InsightView;
  readonly index: number;
  readonly onDismiss: () => void;
}) {
  return (
    <View style={styles.card} testID={`insights-card-${String(index)}`}>
      <Text style={styles.headline}>{headline(insight)}</Text>
      <Text>{evidenceLine(insight.better)}</Text>
      <Text>{evidenceLine(insight.worse)}</Text>
      <Text>{confidenceLine(insight)}</Text>
      <Text>{actionSentence(insight)}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Dismiss this suggestion"
        testID={`insights-dismiss-${String(index)}`}
        onPress={onDismiss}
        style={styles.button}
      >
        <Text style={styles.buttonText}>Dismiss</Text>
      </Pressable>
    </View>
  );
}

export function InsightsScreen({ call }: { readonly call: Call | null }) {
  const { state, dismiss } = useInsights(call);
  if (state.status === 'loading') {
    return (
      <View style={styles.root}>
        <Text testID="insights-loading">Loading…</Text>
      </View>
    );
  }
  if (state.status === 'failed') {
    return (
      <View style={styles.root} testID="insights-failed">
        <Text accessibilityRole="alert" testID="insights-error">
          {INSIGHT_FAILURE_TEXT[state.reason]}
        </Text>
      </View>
    );
  }
  const open = state.data.items.filter(isOpen);
  return (
    <ScrollView contentContainerStyle={styles.root} testID="insights-ready">
      <Text accessibilityRole="header" style={styles.title}>
        Insights
      </Text>
      {state.notice !== undefined ? <Text testID="insights-notice">{state.notice}</Text> : null}
      {open.length === 0 ? (
        <Text testID="insights-empty">{progressLine(state.data)}</Text>
      ) : (
        open.map((i, n) => (
          <CardView key={i.id} insight={i} index={n} onDismiss={() => void dismiss(i.id)} />
        ))
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flexGrow: 1, padding: 24, gap: 16 },
  title: { fontSize: 24, fontWeight: '600' },
  card: { gap: 8, padding: 16, borderRadius: 8, borderWidth: 1, borderColor: '#c9ced6' },
  headline: { fontSize: 16, fontWeight: '600' },
  button: {
    alignSelf: 'flex-start',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: '#1f4fd1',
  },
  buttonText: { color: '#ffffff', fontWeight: '600' },
});
