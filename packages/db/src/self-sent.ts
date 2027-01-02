/**
 * "I sent it myself" (T-1021). The person says they sent an application on the employer's own site.
 * One transaction, under the application row lock that `applyTransition` takes and that the cloud's
 * send line obeys (its click gate needs the state `auto_ready` under the same lock):
 *
 * - the transition `mark_submitted_manually` with the reason `user_reported`;
 * - a pending press of Send is voided, so a press cannot send it a second time (T-1011);
 * - every open needs-you item of the application is closed, because the person has dealt with it.
 *
 * It never touches the cloud's attempt tables. An item that names a durable workflow (the draft and
 * answer steps) is not ours to close: the mark is refused until the person has answered or withdrawn
 * it, or that workflow would wait forever. A `needs_you` application with no draft is refused too,
 * because an undo would have nothing to return to.
 *
 * The caller writes the snapshot of what was sent first (the state machine refuses `submitted`
 * without one), exactly as for an observed send.
 */
import type { TraceOrigin } from '@autopilot/contracts';
import { sql } from 'drizzle-orm';
import { applyTransition, type AppliedTransition } from './applications.js';
import { voidPendingPress } from './send-press.js';
import type { Tx } from './tx.js';

export type SelfSentRefusal = 'workflow_waiting' | 'no_draft';

export class SelfSentRefusedError extends Error {
  override readonly name = 'SelfSentRefusedError';
  constructor(readonly reason: SelfSentRefusal) {
    super(`cannot be marked sent yourself: ${reason}`);
  }
}

export async function markSentByPerson(
  tx: Tx,
  input: {
    readonly userId: string;
    readonly applicationId: string;
    readonly trace: TraceOrigin;
    readonly clientKey?: string;
  },
): Promise<AppliedTransition> {
  const head = await tx.execute<{ state: string }>(
    sql`SELECT state FROM applications
         WHERE id = ${input.applicationId} AND user_id = ${input.userId} FOR UPDATE`,
  );
  if (head.rows[0]?.state === 'needs_you') {
    const blocked = await tx.execute<{ waiting: boolean; drafted: boolean }>(sql`
      SELECT EXISTS (SELECT 1 FROM needs_you_items n
                      WHERE n.application_id = ${input.applicationId}
                        AND n.resolved_at IS NULL AND n.workflow_id IS NOT NULL) AS waiting,
             EXISTS (SELECT 1 FROM application_drafts d
                      WHERE d.application_id = ${input.applicationId}) AS drafted`);
    if (blocked.rows[0]?.waiting === true) throw new SelfSentRefusedError('workflow_waiting');
    if (blocked.rows[0]?.drafted !== true) throw new SelfSentRefusedError('no_draft');
  }
  const applied = await applyTransition(tx, {
    applicationId: input.applicationId,
    event: 'mark_submitted_manually',
    actor: `user:${input.userId}`,
    reason: 'user_reported',
    trace: input.trace,
    ...(input.clientKey === undefined ? {} : { clientKey: input.clientKey }),
  });
  if (!applied.replayed) {
    await voidPendingPress(tx, input.applicationId, 'withdrawn');
    await tx.execute(sql`
      UPDATE needs_you_items SET resolved_at = now(), resolution_kind = 'withdrawn'
       WHERE application_id = ${input.applicationId} AND resolved_at IS NULL`);
  }
  return applied;
}
