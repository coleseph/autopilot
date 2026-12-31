import { ActionForm } from '@autopilot/ui';
import { interviewAction } from './actions.js';

/** One button that sends one action for one interview (schedule, thank-you, dismiss). */
export function Action({ id, action, label }: { id: string; action: string; label: string }) {
  return (
    <ActionForm
      action={interviewAction}
      submitLabel={label}
      variant="secondary"
      pendingText="Saving…"
    >
      <input type="hidden" name="itemId" value={id} />
      <input type="hidden" name="action" value={action} />
    </ActionForm>
  );
}
