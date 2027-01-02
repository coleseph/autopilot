/**
 * "I sent it myself" and its Undo on the phone (T-1021). The rule for when each shows, and every
 * word, is in app-client, so the phone says what web says.
 */
import { useState } from 'react';
import {
  SELF_SENT_TEXT,
  canMarkSent,
  canUndoMarkSent,
  markSent,
  selfSentRefusalText,
  undoMarkSent,
  type PipelineApplication,
  type SelfSentOutcome,
} from '@autopilot/app-client/applications';
import type { Call, Outcome } from '@autopilot/app-client';
import { useWrite } from '../data';
import { WriteNote } from '../shell/notes';
import { Button, InlineStatus, Section, Stack, Text } from '../ui';

type Which = 'mark' | 'undo';
type Note = { readonly tone: 'success' | 'danger'; readonly text: string };

const send = (call: Call, a: { id: string; which: Which }): Promise<Outcome<SelfSentOutcome>> =>
  a.which === 'mark' ? markSent(call, a.id) : undoMarkSent(call, a.id);

export function SelfSent({
  app,
  reload,
}: {
  readonly app: Pick<PipelineApplication, 'id' | 'state' | 'timeline'>;
  readonly reload: () => void;
}) {
  const write = useWrite<{ id: string; which: Which }, SelfSentOutcome>((call, a) => send(call, a));
  const [note, setNote] = useState<Note | null>(null);
  const mark = canMarkSent(app);
  const undo = canUndoMarkSent(app);
  const run = async (which: Which) => {
    setNote(null);
    const res = await write.run({ id: app.id, which });
    if (res === undefined) return;
    if (!res.ok) {
      if (res.reason !== 'signed_out') setNote({ tone: 'danger', text: SELF_SENT_TEXT.failed });
      return;
    }
    if (res.value.ok) {
      reload();
      setNote({
        tone: 'success',
        text: which === 'mark' ? SELF_SENT_TEXT.marked : SELF_SENT_TEXT.undone,
      });
      return;
    }
    setNote({
      tone: 'danger',
      text:
        which === 'undo'
          ? SELF_SENT_TEXT.undoState
          : (selfSentRefusalText(res.value) ?? SELF_SENT_TEXT.state),
    });
  };
  if (!mark && !undo && note === null) return null;
  const shown = write.state.status === 'failed' && write.state.unknownOutcome ? null : note;
  return (
    <Section title={undo ? 'Marked as sent by you' : 'Did you send it yourself?'}>
      <Stack gap="2">
        {mark ? <Text>{SELF_SENT_TEXT.hint}</Text> : null}
        {mark || undo ? (
          <Button
            variant="secondary"
            pending={write.state.status === 'pending'}
            onPress={() => void run(undo ? 'undo' : 'mark')}
          >
            {undo ? SELF_SENT_TEXT.undo : SELF_SENT_TEXT.mark}
          </Button>
        ) : null}
        {shown === null ? null : <InlineStatus tone={shown.tone}>{shown.text}</InlineStatus>}
        <WriteNote state={write.state} />
      </Stack>
    </Section>
  );
}
