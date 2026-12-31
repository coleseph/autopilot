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

/**
 * T-956 AC 3 (later day): a waiting application gets one row that can not be claimed before its day. An
 * Auto send gets its submit, and the send path checks everything again and skips a job that closed
 * meanwhile. A drafted application gets its preparation, which places it again.
 */
export async function enqueueLater(
  tx: Tx,
  row: Parameters<typeof enqueueSend>[1],
  to: string,
  at: Parameters<typeof enqueueSend>[2] & { readonly availableAt: Date },
): Promise<void> {
  if (to === 'auto_ready') return enqueueSend(tx, row, at);
  await enqueueOutbox(tx, {
    userId: row.userId,
    trace: at.trace,
    availableAt: at.availableAt,
    topic: 'workflow.prepare_answers',
    payload: { applicationId: row.id, userId: row.userId },
    idempotencyKey: `${at.eventId}:workflow.prepare_answers`,
  });
}
