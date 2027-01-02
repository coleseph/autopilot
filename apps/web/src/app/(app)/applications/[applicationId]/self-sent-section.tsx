import {
  SELF_SENT_TEXT,
  canMarkSent,
  canUndoMarkSent,
  type PipelineApplication,
} from '@autopilot/app-client/applications';
import { ActionForm, Section } from '@autopilot/ui';
import { markSentAction, undoMarkSentAction } from './actions.js';

/** T-1021: "I sent it myself" while it can be said, and the Undo right after. */
export function SelfSentSection({ app }: { readonly app: PipelineApplication }) {
  const undo = canUndoMarkSent(app);
  if (!undo && !canMarkSent(app)) return null;
  return (
    <Section id="sent-myself" title={undo ? 'Marked as sent by you' : 'Did you send it yourself?'}>
      {undo ? null : <p>{SELF_SENT_TEXT.hint}</p>}
      <ActionForm
        action={undo ? undoMarkSentAction : markSentAction}
        submitLabel={undo ? SELF_SENT_TEXT.undo : SELF_SENT_TEXT.mark}
        variant="secondary"
        pendingText={undo ? SELF_SENT_TEXT.undoing : SELF_SENT_TEXT.marking}
      >
        <input type="hidden" name="applicationId" value={app.id} />
      </ActionForm>
    </Section>
  );
}
