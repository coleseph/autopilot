/**
 * Reminders a week, a day and an hour before an event a person registered for (T-837 part 2e). The
 * finder runs in the `event_sweep` scope and marks what it returns, so a reminder is found once;
 * each notice is then queued in a step of its own, with the kind in the key. A notice lost between
 * the two is the cost of never sending one twice. Ids only.
 */
import { dueEventReminders, enqueueOutbox, type DataAccess } from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';

export const REMINDER_BATCH = 200;

export async function runEventReminders(deps: { readonly data: DataAccess }): Promise<number> {
  const due = await deps.data.withSystemTx(
    { scope: 'event_sweep', reason: 'find event reminders that are due', trace: currentOrigin() },
    (tx) => dueEventReminders(tx, REMINDER_BATCH),
  );
  for (const { userId, eventId, kind } of due)
    await deps.data.withSystemTx(
      { scope: 'workflow_step', userId, reason: 'event reminder notice', trace: currentOrigin() },
      (tx) =>
        enqueueOutbox(tx, {
          userId,
          topic: 'notify.event_reminder',
          payload: { userId, eventId, kind },
          trace: currentOrigin(),
          idempotencyKey: `notify.event_reminder:${userId}:${eventId}:${kind}`,
        }),
    );
  return due.length;
}
