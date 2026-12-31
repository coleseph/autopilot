/**
 * What happens to the application when a needs-you item closes (T-410), split from needs-you.ts.
 */
import type { Actor, TraceOrigin } from '@autopilot/contracts';
import { InvalidTransitionError } from '@autopilot/core';
import { sql } from 'drizzle-orm';
import { applyTransition } from './applications.js';
import { enqueueOutbox } from './outbox.js';
import type { Tx } from './tx.js';

export type SettleOutcome = 'waiting' | 'resuming' | 'resumed' | 'withdrawn' | 'none';

/**
 * After an item closes: once nothing is open and the application is paused in `needs_you`, hand
 * the resolution to the workflow that paused it (raised its application item after the latest
 * entry into needs_you), or apply the transition directly when none waits.
 */
export async function settleApplication(
  tx: Tx,
  s: {
    itemId: string;
    userId: string;
    applicationId: string;
    withdraw: boolean;
    actor: Actor;
    trace: TraceOrigin;
  },
): Promise<SettleOutcome> {
  const open = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM needs_you_items
     WHERE application_id = ${s.applicationId} AND resolved_at IS NULL`);
  if ((open.rows[0]?.n ?? 0) > 0) return 'waiting';
  const head = await tx.execute<{ state: string }>(
    sql`SELECT state FROM applications WHERE id = ${s.applicationId} FOR UPDATE`,
  );
  const state = head.rows[0]?.state;
  if (state === undefined) return 'none';
  if (state !== 'needs_you') return s.withdraw ? withdrawDirectly(tx, s) : 'none';
  const waiting = await tx.execute<{ id: string }>(sql`
    SELECT n.id FROM needs_you_items n
     WHERE n.application_id = ${s.applicationId} AND n.workflow_id IS NOT NULL
       AND n.created_at >= (SELECT max(e.created_at) FROM application_events e
                             WHERE e.application_id = ${s.applicationId}
                               AND e.to_state = 'needs_you')
     ORDER BY n.created_at DESC LIMIT 1`);
  const waitingItem = waiting.rows[0]?.id;
  if (waitingItem !== undefined) {
    await enqueueOutbox(tx, {
      userId: s.userId,
      topic: 'workflow.needs_you_resolved',
      payload: {
        applicationId: s.applicationId,
        userId: s.userId,
        itemId: waitingItem,
        resolution: s.withdraw ? 'withdraw' : 'resolved',
      },
      trace: s.trace,
      idempotencyKey: `needs_you:${s.itemId}`,
    });
    return 'resuming';
  }
  if (s.withdraw) return withdrawDirectly(tx, s);
  await applyTransition(tx, {
    applicationId: s.applicationId,
    event: 'resolve_needs_you',
    actor: s.actor,
    reason: 'user_action',
    trace: s.trace,
  });
  return 'resumed';
}

async function withdrawDirectly(
  tx: Tx,
  s: { applicationId: string; actor: Actor; trace: TraceOrigin },
): Promise<SettleOutcome> {
  try {
    await applyTransition(tx, {
      applicationId: s.applicationId,
      event: 'withdraw',
      actor: s.actor,
      reason: 'user_action',
      trace: s.trace,
    });
    return 'withdrawn';
  } catch (err) {
    if (err instanceof InvalidTransitionError) return 'none';
    throw err;
  }
}
