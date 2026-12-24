/**
 * The phone handoff reminder (T-732 §6). `approve` writes `application.approved`; this workflow
 * sleeps two hours (durable, survives restarts), then checks whether the application is still in
 * the ready list (approved, One-tap, approval still current). If it is, it queues one
 * `notify.ready_on_computer` for the user under the key `ready_on_computer:<user>:<UTC day>`, so
 * however many jobs a user approves in a day they get at most one reminder. Nothing here submits.
 */
import { enqueueOutbox, isReadyForComputer, type DataAccess } from '@autopilot/db';
import { currentOrigin, currentTraceId } from '@autopilot/observability';
import { DBOS } from '@dbos-inc/dbos-sdk';
import { z } from 'zod';
import { defineWorkflow } from './define.js';
import { step } from './steps.js';

export const READY_REMINDER_DELAY_MS = 2 * 60 * 60 * 1000;

export const ReadyReminderInput = z.object({
  applicationId: z.uuid(),
  userId: z.uuid(),
});

/** The day key in UTC, so the dedupe does not depend on the worker's zone. */
export const readyReminderKey = (userId: string, at: Date): string =>
  `ready_on_computer:${userId}:${at.toISOString().slice(0, 10)}`;

export function registerReadyReminder(
  data: DataAccess,
  options: { delayMs?: number; now?: () => Date } = {},
) {
  const delayMs = options.delayMs ?? READY_REMINDER_DELAY_MS;
  const now = options.now ?? (() => new Date());
  return defineWorkflow('application.ready_reminder', ReadyReminderInput, async (input) => {
    await DBOS.sleepms(delayMs);
    return step('ready_reminder.check', () =>
      data.withSystemTx(
        {
          scope: 'workflow_step',
          userId: input.userId,
          reason: `workflow ${DBOS.workflowID ?? ''} ready_reminder.check`.trim(),
          traceId: currentTraceId() ?? `wf:${DBOS.workflowID ?? 'none'}`,
        },
        async (tx) => {
          if (!(await isReadyForComputer(tx, input.applicationId))) return 'not_ready' as const;
          const queued = await enqueueOutbox(tx, {
            userId: input.userId,
            topic: 'notify.ready_on_computer',
            payload: { userId: input.userId },
            trace: currentOrigin(),
            idempotencyKey: readyReminderKey(input.userId, now()),
          });
          return queued ? ('queued' as const) : ('already_today' as const);
        },
      ),
    );
  });
}
