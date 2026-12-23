/**
 * The batch ledger (T-713 part 3, migration 0069): one row per submitted Message Batch. System
 * scope `enrich_batch` only. Holds the provider's batch id and the budget hold id, never a request
 * body, a posting or anything about a user.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export type LlmBatchState = 'submitted' | 'collected' | 'expired';

export interface LlmBatchRow {
  readonly id: string;
  readonly route: string;
  readonly providerBatchId: string;
  readonly reservationId: string;
  readonly groupId: string;
  readonly itemCount: number;
  readonly state: LlmBatchState;
  readonly createdAt: Date;
}

interface Row extends Record<string, unknown> {
  id: string;
  route: string;
  provider_batch_id: string;
  reservation_id: string;
  group_id: string;
  item_count: number;
  state: LlmBatchState;
  created_at: Date | string;
}

const toRow = (r: Row): LlmBatchRow => ({
  id: r.id,
  route: r.route,
  providerBatchId: r.provider_batch_id,
  reservationId: r.reservation_id,
  groupId: r.group_id,
  itemCount: r.item_count,
  state: r.state,
  createdAt: new Date(r.created_at),
});

/** Records a submitted batch and returns its row id. */
export async function recordLlmBatch(
  tx: Tx,
  b: {
    readonly route: string;
    readonly providerBatchId: string;
    readonly reservationId: string;
    /** Shared by the batches of one job set (one per route). */
    readonly groupId: string;
    readonly itemCount: number;
  },
): Promise<string> {
  const res = await tx.execute<{ id: string }>(sql`
    INSERT INTO llm_batches (route, provider_batch_id, reservation_id, group_id, item_count)
    VALUES (${b.route}, ${b.providerBatchId}, ${b.reservationId}::uuid, ${b.groupId}::uuid, ${b.itemCount})
    RETURNING id`);
  const id = res.rows[0]?.id;
  if (id === undefined) throw new Error('llm_batches insert returned no row');
  return id;
}

/** Batches still awaiting collection for a route, oldest first. */
export async function listOpenLlmBatches(tx: Tx, route: string): Promise<readonly LlmBatchRow[]> {
  const res = await tx.execute<Row>(sql`
    SELECT id, route, provider_batch_id, reservation_id, group_id, item_count, state, created_at
      FROM llm_batches WHERE route = ${route} AND state = 'submitted'
     ORDER BY created_at, id`);
  return res.rows.map(toRow);
}

/**
 * Moves a submitted batch to `collected` or `expired`. True when this call moved it; false when it
 * was already closed (so a repeated step is harmless and never moves a closed batch back).
 */
export async function closeLlmBatch(
  tx: Tx,
  id: string,
  state: 'collected' | 'expired',
): Promise<boolean> {
  const res = await tx.execute<{ id: string }>(sql`
    UPDATE llm_batches SET state = ${state}, collected_at = now()
     WHERE id = ${id}::uuid AND state = 'submitted' RETURNING id`);
  return res.rows.length === 1;
}

export interface FinishedBatch {
  readonly id: string;
  /** True when any batch of its group expired: the group's results are incomplete. */
  readonly lost: boolean;
}

/**
 * Batches that are closed, whose whole group is closed (nothing of the group still submitted) and
 * that still have jobs marked,
 * newest first, at most `limit`. The workflow releases these batches' jobs: upgraded when the group
 * was collected, simply unmarked when any of it expired. A batch stays in this list until its jobs
 * are released, so a crash between closing and releasing loses nothing.
 */
export async function listFinishedBatches(
  tx: Tx,
  limit: number,
): Promise<readonly FinishedBatch[]> {
  const res = await tx.execute<{ id: string; lost: boolean }>(sql`
    SELECT b.id,
           EXISTS (SELECT 1 FROM llm_batches g WHERE g.group_id = b.group_id AND g.state = 'expired') AS lost
      FROM llm_batches b
     WHERE b.state <> 'submitted'
       AND EXISTS (SELECT 1 FROM jobs j WHERE j.enrich_batch_id = b.id)
       AND NOT EXISTS (SELECT 1 FROM llm_batches g WHERE g.group_id = b.group_id AND g.state = 'submitted')
     ORDER BY b.created_at DESC, b.id
     LIMIT ${Math.trunc(limit)}`);
  return res.rows.map((r) => ({ id: r.id, lost: r.lost }));
}
