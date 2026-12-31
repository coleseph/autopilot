import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { loadInterviews } from '@autopilot/app-client/interviews';
import type { InterviewItem } from '@autopilot/contracts';
import { bucketOf, type QueueBucket } from '@autopilot/core';
import { factsOf } from '@autopilot/app-client/interviews';
import { keyOf, useQuery, type Query } from '../data';
import { OFFLINE_WRITE } from '../data/copy';
import { OldDataBanner, WriteNote } from '../shell/notes';
import { ScreenHeader } from '../shell/screen-header';
import { StateView, stateKindFor } from '../shell/state-view';
import { Button, Text, space, useTheme } from '../ui';
import { QueueItem } from './queue-item';
import { useQueueActions } from './use-queue-actions';

const BUCKETS: readonly { id: QueueBucket; label: string; empty: string }[] = [
  {
    id: 'ready_to_schedule',
    label: 'Ready to schedule',
    empty: 'Nothing is waiting on you to pick a time.',
  },
  { id: 'upcoming', label: 'Upcoming', empty: 'No interviews are scheduled.' },
  { id: 'follow_up', label: 'Follow-ups', empty: 'No thank-you notes are due.' },
];

type Ready = Extract<Query<readonly InterviewItem[]>['state'], { status: 'ready' }>;

function Queue({
  items,
  state,
  query,
  openPrep,
}: {
  readonly items: readonly InterviewItem[];
  readonly state: Ready;
  readonly query: Query<readonly InterviewItem[]>;
  readonly openPrep: ((itemId: string) => void) | undefined;
}) {
  const actions = useQueueActions(query.refresh);
  const now = new Date();
  const controls = {
    disabled: state.old || actions.write.state.status === 'pending',
    pending: actions.write.state.status === 'pending',
    run: actions.run,
    ...(openPrep === undefined ? {} : { openPrep }),
  };
  return (
    <>
      {state.old ? (
        <OldDataBanner fetchedAt={state.fetchedAt} now={Date.now()} onRetry={query.refresh} />
      ) : null}
      {state.old ? <Text color="textMuted">{OFFLINE_WRITE}</Text> : null}
      {actions.message === null ? null : (
        <Text
          accessibilityRole={actions.message.ok ? undefined : 'alert'}
          accessibilityLiveRegion="polite"
          testID={actions.message.ok ? 'interviews-notice' : 'interviews-write-error'}
          {...(actions.message.ok ? {} : { color: 'danger' as const })}
        >
          {actions.message.text}
        </Text>
      )}
      <WriteNote state={actions.write.state} />
      {BUCKETS.map((b) => {
        const rows = items.filter((i) => bucketOf(factsOf(i, now)) === b.id);
        return (
          <View key={b.id} style={styles.group}>
            <Text variant="lg" bold accessibilityRole="header">
              {`${b.label} (${String(rows.length)})`}
            </Text>
            {rows.length === 0 ? <Text color="textMuted">{b.empty}</Text> : null}
            {rows.map((i) => (
              <QueueItem key={i.id} item={i} bucket={b.id} now={now} controls={controls} />
            ))}
          </View>
        );
      })}
    </>
  );
}

/** The interview action queue (T-927): what to schedule, what is coming up, and which thank-yous are due. */
export function InterviewsScreen({
  onOpenPrep,
  onOpenPractice,
}: {
  readonly onOpenPrep?: (itemId: string) => void;
  readonly onOpenPractice?: () => void;
}) {
  const { colors } = useTheme();
  const query = useQuery(keyOf('interviews.list'), loadInterviews);
  const { state } = query;
  const failure = state.status === 'error' ? stateKindFor(state.reason, state.offline) : null;
  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <ScreenHeader title="Interviews" />
      {onOpenPractice === undefined ? null : (
        <Button variant="secondary" testID="open-practice" onPress={onOpenPractice}>
          Practice interviews
        </Button>
      )}
      <ScrollView
        contentContainerStyle={styles.body}
        refreshControl={<RefreshControl refreshing={query.refreshing} onRefresh={query.refresh} />}
      >
        {state.status === 'loading' ? (
          <View testID="interviews-loading">
            <StateView kind="loading" />
          </View>
        ) : null}
        {state.status === 'error' ? (
          <View testID="interviews-failed">
            {failure === null ? (
              <Text accessibilityRole="alert">
                You have been signed out. Sign in again to continue.
              </Text>
            ) : (
              <StateView kind={failure} traceId={state.traceId} onRetry={query.refresh} />
            )}
          </View>
        ) : null}
        {state.status === 'ready' && state.data.length === 0 ? (
          <View testID="interviews-empty">
            <StateView
              kind="empty"
              title="No interviews yet"
              description="When an employer asks to talk, scheduling and prep show up here, along with the Coach."
            />
          </View>
        ) : null}
        {state.status === 'ready' && state.data.length > 0 ? (
          <View testID="interviews-ready" style={styles.body}>
            <Queue items={state.data} state={state} query={query} openPrep={onOpenPrep} />
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, padding: space.space4 },
  body: { gap: space.space3, paddingBottom: space.space6 },
  group: { gap: space.space2 },
});
