import type { TraceOrigin } from '@autopilot/contracts';
import { enqueueOutbox } from './outbox.js';
import type { Tx } from './tx.js';

/**
 * The outbox row that sends an automatic application. A job an employer wrote in the app is delivered
 * by the privacy worker, and no browser is started for it (T-969); every other one goes to the runner.
 */
export async function enqueueSend(
  tx: Tx,
  row: { readonly id: string; readonly userId: string; readonly ats: string | null },
  at: { readonly eventId: string; readonly trace: TraceOrigin; readonly availableAt?: Date },
): Promise<void> {
  const { eventId, ...when } = at;
  const ids = { applicationId: row.id, userId: row.userId };
  if (row.ats === 'autopilot')
    await enqueueOutbox(tx, {
      ...when,
      userId: row.userId,
      topic: 'workflow.deliver_in_app',
      payload: ids,
      idempotencyKey: `${eventId}:workflow.deliver_in_app`,
    });
  else
    await enqueueOutbox(tx, {
      ...when,
      userId: row.userId,
      topic: 'workflow.submit',
      payload: { ...ids, lane: 'auto' },
      idempotencyKey: `${eventId}:workflow.submit`,
    });
}
