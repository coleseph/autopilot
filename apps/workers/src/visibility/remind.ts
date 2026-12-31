/**
 * The reminders of the 60-day end (T-975 part 3, docs/design/T-975.md D5): 7 days and 1 day before a
 * candidate's visibility ends. The finder runs in the `visibility_expire` scope and marks what it
 * returns, so a reminder is found once; each user's notice is then queued in a step of its own, with
 * the day in the key. A notice lost between the two is the cost of never sending one twice.
 */
import { dueReminders, enqueueOutbox, type DataAccess } from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';

export async function runVisibilityReminders(deps: {
  readonly data: DataAccess;
  readonly now?: () => Date;
}): Promise<number> {
  const day = (deps.now?.() ?? new Date()).toISOString().slice(0, 10);
  const due = await deps.data.withSystemTx(
    {
      scope: 'visibility_expire',
      reason: 'find candidates whose visibility ends soon',
      trace: currentOrigin(),
    },
    (tx) => dueReminders(tx),
  );
  for (const { userId, step } of due)
    await deps.data.withSystemTx(
      {
        scope: 'workflow_step',
        userId,
        reason: 'visibility ending notice',
        trace: currentOrigin(),
      },
      (tx) =>
        enqueueOutbox(tx, {
          userId,
          topic: 'notify.visibility_ending',
          payload: { userId, step },
          trace: currentOrigin(),
          idempotencyKey: `notify.visibility_ending:${userId}:${String(step)}:${day}`,
        }),
    );
  return due.length;
}
