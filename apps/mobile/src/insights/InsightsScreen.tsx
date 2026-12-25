/**
 * Insights (T-929): what the person's own applications suggest. Every sentence comes from
 * `@autopilot/app-client/insights`; nothing here computes a statistic or changes a setting. Reads go
 * through the data layer (`useQuery`, so cached data shows at once and old data is marked), the
 * accept and dismiss writes through `useWrite` (one call per tap, blocked offline), and each failure
 * is one of the shell's states. Accepting asks first and says what it does: it only records that the
 * person took the advice.
 */
import { useState } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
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
  type InsightNotice,
  type InsightsResponse,
} from '@autopilot/app-client/insights';
import type { FailureReason } from '@autopilot/app-client';
import type { InsightView } from '@autopilot/contracts';
import { keyOf, useQuery, useWrite, type Query, type QueryState, type WriteState } from '../data';
import { OFFLINE_WRITE } from '../data/copy';
import { OldDataBanner, WriteNote } from '../shell/notes';
import { StateView, stateKindFor } from '../shell/state-view';
import { Badge, Button, Card, PageHeader, Sheet, Stack, Text, space, useTheme } from '../ui';

const KEY = keyOf('insights.list');
const INTRO =
  'What your own applications suggest. We only show a suggestion when each group it compares has enough applications behind it, and we never change a setting for you.';

type ReadyState = Extract<QueryState<InsightsResponse>, { status: 'ready' }>;
type Decision = 'accept' | 'dismiss';
interface Args {
  readonly id: string;
  readonly decision: Decision;
}

function Failure({
  reason,
  traceId,
  offline,
  onRetry,
}: {
  readonly reason: FailureReason;
  readonly traceId: string;
  readonly offline: boolean;
  readonly onRetry: () => void;
}) {
  const { colors } = useTheme();
  const kind = stateKindFor(reason, offline);
  return (
    <View testID="insights-failed" style={{ flex: 1, backgroundColor: colors.bg }}>
      {kind === null ? (
        <Text accessibilityRole="alert" testID="insights-error" style={{ padding: space.space4 }}>
          {INSIGHT_FAILURE_TEXT.signed_out}
        </Text>
      ) : (
        <StateView kind={kind} traceId={traceId} onRetry={onRetry} />
      )}
    </View>
  );
}

function ConfirmAccept({
  insight,
  onConfirm,
  onClose,
}: {
  readonly insight: InsightView | null;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
}) {
  return (
    <Sheet
      visible={insight !== null}
      title="Mark this as taken?"
      onClose={onClose}
      closeLabel="Not now"
    >
      {insight === null ? null : (
        <Stack gap="3">
          <Text>{headline(insight)}</Text>
          <Text>{actionSentence(insight)}</Text>
          <Text color="textMuted">
            This only records that you are taking this suggestion, so we can track how it goes. It
            does not change any setting, and you can still ignore it.
          </Text>
          <Button testID="insights-confirm-accept" onPress={onConfirm}>
            I will do this
          </Button>
        </Stack>
      )}
    </Sheet>
  );
}

function CardView({
  insight,
  index,
  busy,
  blocked,
  onAccept,
  onDismiss,
}: {
  readonly insight: InsightView;
  readonly index: number;
  readonly busy: boolean;
  readonly blocked: boolean;
  readonly onAccept: () => void;
  readonly onDismiss: () => void;
}) {
  const label = headline(insight);
  return (
    <Card testID={`insights-card-${String(index)}`}>
      <Stack gap="2">
        {insight.status === 'applied' ? <Badge tone="info">Taken</Badge> : null}
        {insight.status === 'dismissed' ? <Badge tone="info">Dismissed</Badge> : null}
        <Text variant="lg" bold accessibilityRole="header">
          {label}
        </Text>
        <Text>{evidenceLine(insight.better)}</Text>
        <Text>{evidenceLine(insight.worse)}</Text>
        <Text color="textMuted">{confidenceLine(insight)}</Text>
        <Text>{actionSentence(insight)}</Text>
        {isOpen(insight) ? (
          <Stack gap="2">
            <Button
              testID={`insights-accept-${String(index)}`}
              accessibilityLabel={`I will do this: ${label}`}
              pending={busy}
              disabled={blocked}
              onPress={onAccept}
            >
              I will do this
            </Button>
            <Button
              variant="secondary"
              testID={`insights-dismiss-${String(index)}`}
              accessibilityLabel={`Dismiss this suggestion: ${label}`}
              pending={busy}
              disabled={blocked}
              onPress={onDismiss}
            >
              Dismiss
            </Button>
          </Stack>
        ) : null}
      </Stack>
    </Card>
  );
}

function Banners({
  notice,
  write,
}: {
  readonly notice: InsightNotice | null;
  readonly write: WriteState;
}) {
  return (
    <>
      {notice === null ? null : (
        <Text accessibilityRole="alert" testID="insights-notice">
          {INSIGHT_NOTICES[notice]}
        </Text>
      )}
      {write.status === 'failed' && !write.unknownOutcome ? (
        <Text accessibilityRole="alert" testID="insights-write-error" color="danger">
          {INSIGHT_FAILURE_TEXT[write.reason]}
        </Text>
      ) : null}
      <WriteNote state={write} />
    </>
  );
}

function Suggestions({
  data,
  busy,
  blocked,
  onAccept,
  onDismiss,
}: {
  readonly data: InsightsResponse;
  readonly busy: boolean;
  readonly blocked: boolean;
  readonly onAccept: (insight: InsightView) => void;
  readonly onDismiss: (id: string) => void;
}) {
  if (data.items.length === 0) {
    return (
      <View testID="insights-empty">
        <StateView kind="empty" title="Nothing to suggest yet" description={progressLine(data)} />
      </View>
    );
  }
  return (
    <Stack gap="3">
      {data.items.map((item, n) => (
        <CardView
          key={item.id}
          insight={item}
          index={n}
          busy={busy}
          blocked={blocked}
          onAccept={() => {
            onAccept(item);
          }}
          onDismiss={() => {
            onDismiss(item.id);
          }}
        />
      ))}
    </Stack>
  );
}

function Ready({
  data,
  state,
  query,
}: {
  readonly data: InsightsResponse;
  readonly state: ReadyState;
  readonly query: Query<InsightsResponse>;
}) {
  const { colors } = useTheme();
  const write = useWrite<Args, true>((call, { id, decision }) => decideInsight(call, id, decision));
  const [confirming, setConfirming] = useState<InsightView | null>(null);
  const [notice, setNotice] = useState<InsightNotice | null>(null);

  const decide = async (id: string, decision: Decision) => {
    setNotice(null);
    const outcome = await write.run({ id, decision });
    if (outcome?.ok !== true) return;
    setNotice(decision === 'accept' ? 'accepted' : 'dismissed');
    query.refresh();
  };
  const blocked = state.old;
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }} testID="insights-ready">
      {blocked ? (
        <OldDataBanner fetchedAt={state.fetchedAt} now={Date.now()} onRetry={query.refresh} />
      ) : null}
      <ScrollView
        contentContainerStyle={{ padding: space.space3, gap: space.space4 }}
        refreshControl={<RefreshControl refreshing={query.refreshing} onRefresh={query.refresh} />}
      >
        <PageHeader title="Insights" description={INTRO} />
        <Banners notice={notice} write={write.state} />
        {blocked ? <Text color="textMuted">{OFFLINE_WRITE}</Text> : null}
        <Suggestions
          data={data}
          busy={write.state.status === 'pending'}
          blocked={blocked}
          onAccept={setConfirming}
          onDismiss={(id) => void decide(id, 'dismiss')}
        />
      </ScrollView>
      <ConfirmAccept
        insight={confirming}
        onClose={() => {
          setConfirming(null);
        }}
        onConfirm={() => {
          const id = confirming?.id;
          setConfirming(null);
          if (id !== undefined) void decide(id, 'accept');
        }}
      />
    </View>
  );
}

export function InsightsScreen() {
  const { colors } = useTheme();
  const query = useQuery(KEY, loadInsights);
  const { state } = query;
  if (state.status === 'loading') {
    return (
      <View testID="insights-loading" style={{ flex: 1, backgroundColor: colors.bg }}>
        <StateView kind="loading" />
      </View>
    );
  }
  if (state.status === 'error') {
    return (
      <Failure
        reason={state.reason}
        traceId={state.traceId}
        offline={state.offline}
        onRetry={query.refresh}
      />
    );
  }
  return <Ready data={state.data} state={state} query={query} />;
}
