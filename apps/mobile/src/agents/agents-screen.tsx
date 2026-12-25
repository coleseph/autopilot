import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import {
  AGENTS_FAILURE_TEXT,
  groupActions,
  type AgentActionView,
} from '@autopilot/app-client/agents';
import { loadAgentActions } from '@autopilot/app-client/agents';
import { Link } from 'expo-router';
import { keyOf, useQuery } from '../data';
import { OldDataBanner, WriteNote } from '../shell/notes';
import { ScreenHeader } from '../shell/screen-header';
import { StateView, stateKindFor } from '../shell/state-view';
import { Text, space, useTheme } from '../ui';
import { DraftCard } from './draft-card';
import { HandoffPanel } from './handoff-panel';
import { defaultPorts, type AgentsPorts } from './ports';
import { useDecisions } from './use-decisions';

/** Drafts waiting, drafts approved and ready to hand over, and history, in web's words (T-930 D2). */
export function AgentsScreen({ ports = defaultPorts }: { readonly ports?: AgentsPorts }) {
  const { colors } = useTheme();
  const query = useQuery(keyOf('agents.listActions'), loadAgentActions);
  const decisions = useDecisions(ports, query.refresh);
  const { state } = query;
  const failure = state.status === 'error' ? stateKindFor(state.reason, state.offline) : null;
  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <ScreenHeader title="Agents" />
      <ScrollView
        contentContainerStyle={styles.body}
        refreshControl={<RefreshControl refreshing={query.refreshing} onRefresh={query.refresh} />}
      >
        <Text variant="sm" color="textMuted">
          Agents only draft. Nothing is sent, and nothing is handed over, until you approve it here.
        </Text>
        <Link href="/more/agents/contacts">Manage your contacts</Link>
        {state.status === 'loading' ? <StateView kind="loading" /> : null}
        {state.status === 'error' && failure !== null ? (
          <StateView
            kind={failure}
            traceId={state.traceId}
            description={AGENTS_FAILURE_TEXT[state.reason]}
            onRetry={query.refresh}
          />
        ) : null}
        {state.status === 'ready' ? (
          <Ready
            actions={state.data}
            old={state.old ? state.fetchedAt : null}
            retry={query.refresh}
            decisions={decisions}
            ports={ports}
          />
        ) : null}
      </ScrollView>
    </View>
  );
}

function Ready({
  actions,
  old,
  retry,
  decisions,
  ports,
}: {
  readonly actions: readonly AgentActionView[];
  readonly old: number | null;
  readonly retry: () => void;
  readonly decisions: ReturnType<typeof useDecisions>;
  readonly ports: AgentsPorts;
}) {
  const groups = groupActions(actions, new Date());
  const shared = {
    busy: decisions.busy,
    onApprove: decisions.onApprove,
    onReject: decisions.onReject,
    onHandOver: decisions.onHandOver,
  };
  return (
    <>
      {old === null ? null : <OldDataBanner fetchedAt={old} now={Date.now()} onRetry={retry} />}
      {decisions.notice === null ? null : (
        <Text accessibilityLiveRegion="polite">{decisions.notice}</Text>
      )}
      <WriteNote state={decisions.approve.state} />
      <WriteNote state={decisions.reject.state} />
      <WriteNote state={decisions.execute.state} />
      <Group
        title="Waiting for you"
        empty="No drafts waiting. When an agent writes something for you, it shows up here to approve or reject."
        items={groups.pending}
        actions={shared}
      />
      <Group
        title="Approved, ready to hand over"
        items={groups.approved}
        actions={shared}
        hideWhenEmpty
      />
      {decisions.handoff === null ? null : (
        <HandoffPanel
          result={decisions.handoff.result}
          copy={ports.copy}
          onClose={decisions.dismissHandoff}
        />
      )}
      <Group title="History" empty="Nothing decided yet." items={groups.history} />
    </>
  );
}

function Group({
  title,
  empty,
  items,
  actions,
  hideWhenEmpty = false,
}: {
  readonly title: string;
  readonly empty?: string;
  readonly items: readonly AgentActionView[];
  readonly actions?: React.ComponentProps<typeof DraftCard>['actions'];
  readonly hideWhenEmpty?: boolean;
}) {
  if (items.length === 0 && hideWhenEmpty) return null;
  return (
    <View style={styles.group}>
      <Text variant="lg" accessibilityRole="header">
        {title}
      </Text>
      {items.length === 0 ? <Text color="textMuted">{empty}</Text> : null}
      {items.map((d) => (
        <DraftCard key={d.id} draft={d} actions={actions} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, padding: space.space4 },
  body: { gap: space.space3, paddingBottom: space.space6 },
  group: { gap: space.space2 },
});
