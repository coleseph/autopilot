import { useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { PREP_TABS, loadPrepPack, statusText, tabOf } from '@autopilot/app-client/interviews';
import type { PrepPack } from '@autopilot/contracts';
import { keyOf, useQuery, type Query } from '../data';
import { OFFLINE_WRITE } from '../data/copy';
import { OldDataBanner, WriteNote } from '../shell/notes';
import { ScreenHeader } from '../shell/screen-header';
import { StateView, stateKindFor } from '../shell/state-view';
import { Button, Tabs, Text, space, useTheme } from '../ui';
import { Asks, Company, Gaps, Questions } from './prep-sections';
import { Rebuild } from './rebuild';
import { StoryCard } from './story-card';
import { usePrepActions, type PrepActions } from './use-prep-actions';

type Ready = Extract<Query<PrepPack>['state'], { status: 'ready' }>;

function Stories({
  pack,
  disabled,
  pending,
  run,
}: {
  readonly pack: PrepPack;
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly run: Parameters<typeof StoryCard>[0]['run'];
}) {
  if (pack.stories.length === 0) return <Text>No stories yet.</Text>;
  return (
    <View style={styles.body}>
      <Text accessibilityLiveRegion="polite">
        {`${String(pack.stories.length)} ${pack.stories.length === 1 ? 'story' : 'stories'} in this pack.`}
      </Text>
      {pack.stories.map((s) => (
        <StoryCard key={s.id} story={s} disabled={disabled} pending={pending} run={run} />
      ))}
    </View>
  );
}

function Notices({
  state,
  query,
  actions,
}: {
  readonly state: Ready;
  readonly query: Query<PrepPack>;
  readonly actions: PrepActions;
}) {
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
          testID={actions.message.ok ? 'prep-notice' : 'prep-write-error'}
          {...(actions.message.ok ? {} : { color: 'danger' as const })}
        >
          {actions.message.text}
        </Text>
      )}
      <WriteNote state={actions.write.state} />
    </>
  );
}

function Pack({
  pack,
  state,
  query,
}: {
  readonly pack: PrepPack;
  readonly state: Ready;
  readonly query: Query<PrepPack>;
}) {
  const [tab, setTab] = useState(tabOf(undefined));
  const actions = usePrepActions(pack.itemId, query.refresh);
  const pending = actions.write.state.status === 'pending';
  const disabled = state.old || pending;
  const status = statusText(pack);
  return (
    <View style={styles.body} testID="prep-ready">
      <Notices state={state} query={query} actions={actions} />
      {status === null ? null : <Text testID="prep-status">{status}</Text>}
      {pack.status === 'needs_link' ? (
        <StateView
          kind="empty"
          title="No prep pack yet"
          description="Link this interview to an application to get a prep pack."
        />
      ) : (
        <>
          <Rebuild
            pack={pack}
            disabled={disabled}
            pending={pending}
            onRebuild={(stage) => void actions.run({ kind: 'rebuild', stage })}
          />
          <Tabs
            label="Prep sections"
            tabs={PREP_TABS}
            value={tab}
            onChange={(t) => {
              setTab(tabOf(t));
            }}
          >
            {tab === 'questions' ? (
              <Questions
                pack={pack}
                onStory={() => {
                  setTab('stories');
                }}
              />
            ) : null}
            {tab === 'stories' ? (
              <Stories pack={pack} disabled={disabled} pending={pending} run={actions.run} />
            ) : null}
            {tab === 'gaps' ? <Gaps pack={pack} /> : null}
            {tab === 'ask' ? <Asks pack={pack} /> : null}
            {tab === 'company' ? <Company pack={pack} /> : null}
          </Tabs>
        </>
      )}
    </View>
  );
}

/**
 * The interview prep pack (T-927 part 2): questions, stories, gaps, what to ask and the company
 * brief. It renders from memory only: nothing from the pack, and no story text, is written to disk
 * or logged (T-911 R1). `onBack` is the route's own back step.
 */
export function PrepScreen({
  itemId,
  onBack,
}: {
  readonly itemId: string;
  readonly onBack: () => void;
}) {
  const { colors } = useTheme();
  const query = useQuery(keyOf('interviews.prep', { itemId }), (call) =>
    loadPrepPack(call, itemId),
  );
  const { state } = query;
  const failure = state.status === 'error' ? stateKindFor(state.reason, state.offline) : null;
  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <ScreenHeader title="Interview prep" />
      <Button variant="ghost" testID="prep-back" onPress={onBack}>
        Back to interviews
      </Button>
      <ScrollView
        contentContainerStyle={styles.body}
        refreshControl={<RefreshControl refreshing={query.refreshing} onRefresh={query.refresh} />}
      >
        {state.status === 'loading' ? (
          <View testID="prep-loading">
            <StateView kind="loading" />
          </View>
        ) : null}
        {state.status === 'error' ? (
          <View testID="prep-failed">
            {failure === null ? (
              <Text accessibilityRole="alert">
                You have been signed out. Sign in again to continue.
              </Text>
            ) : (
              <StateView kind={failure} traceId={state.traceId} onRetry={query.refresh} />
            )}
          </View>
        ) : null}
        {state.status === 'ready' ? <Pack pack={state.data} state={state} query={query} /> : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, padding: space.space4 },
  body: { gap: space.space3, paddingBottom: space.space6 },
});
