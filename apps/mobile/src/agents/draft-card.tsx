import { StyleSheet, View } from 'react-native';
import { AGENT_LABEL, STATUS_TEXT, type AgentActionView } from '@autopilot/app-client/agents';
import { Badge, Button, Card, Text, space } from '../ui';

export interface DraftActions {
  readonly onApprove: (id: string) => void;
  readonly onReject: (id: string) => void;
  readonly onHandOver: (id: string) => void;
  /** True while any decision is running: every button is off, so a double tap does nothing. */
  readonly busy: boolean;
}

/** One draft with its whole text, so an approval is on what the person read (T-930 D3). */
export function DraftCard({
  draft,
  actions,
}: {
  readonly draft: AgentActionView;
  readonly actions?: DraftActions | undefined;
}) {
  const who = [draft.recipientName, draft.recipientEmailMasked].filter(Boolean).join(', ');
  return (
    <Card accessibilityLabel={`${AGENT_LABEL[draft.agentType]} draft`}>
      <View style={styles.head}>
        <Badge tone={draft.status === 'pending_approval' ? 'attention' : 'neutral'}>
          {STATUS_TEXT[draft.status]}
        </Badge>
        <Text variant="sm">{AGENT_LABEL[draft.agentType]}</Text>
      </View>
      {who === '' ? null : <Text variant="sm">To {who}</Text>}
      {draft.subject === null ? null : <Text variant="lg">{draft.subject}</Text>}
      {draft.body === null ? null : <Text selectable>{draft.body}</Text>}
      {actions === undefined ? null : <DraftButtons draft={draft} actions={actions} />}
    </Card>
  );
}

function DraftButtons({
  draft,
  actions,
}: {
  readonly draft: AgentActionView;
  readonly actions: DraftActions;
}) {
  if (draft.status === 'pending_approval') {
    return (
      <View style={styles.buttons}>
        <Button
          disabled={actions.busy}
          onPress={() => {
            actions.onApprove(draft.id);
          }}
        >
          Approve this draft
        </Button>
        <Button
          variant="secondary"
          disabled={actions.busy}
          onPress={() => {
            actions.onReject(draft.id);
          }}
        >
          Reject this draft
        </Button>
      </View>
    );
  }
  if (draft.status === 'approved' && (draft.channel === 'mailto' || draft.channel === 'copy')) {
    return (
      <Button
        disabled={actions.busy}
        onPress={() => {
          actions.onHandOver(draft.id);
        }}
      >
        Get my message
      </Button>
    );
  }
  return null;
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: space.space2 },
  buttons: { gap: space.space2 },
});
