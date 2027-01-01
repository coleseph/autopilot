/**
 * The staff work queue's ages for the overdue alarm (T-860). Run under system scope `ops_metrics`.
 * `app_staff_queue_ages` returns, for each kind that has an age, how many wait and how long the
 * oldest has waited, in seconds. No id, board or row leaves it.
 */
import { STAFF_TASK_KINDS } from '@autopilot/contracts';
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export interface StaffQueueAge {
  readonly kind: string;
  readonly waiting: number;
  readonly oldestSeconds: number;
}

/** The kinds that wait past their promised time: how many kinds, and which. */
export function overdueKinds(ages: readonly StaffQueueAge[]): string[] {
  const promise = new Map(STAFF_TASK_KINDS.map((k) => [k.kind, k.promiseHours * 3600]));
  return ages
    .filter((a) => a.waiting > 0 && a.oldestSeconds > (promise.get(a.kind) ?? Infinity))
    .map((a) => a.kind);
}

export async function readStaffQueueAges(tx: Tx): Promise<StaffQueueAge[]> {
  const res = await tx.execute<{ kind: string; waiting: number; oldest_seconds: number }>(
    sql`SELECT * FROM app_staff_queue_ages()`,
  );
  return res.rows.map((r) => ({
    kind: r.kind,
    waiting: r.waiting,
    oldestSeconds: r.oldest_seconds,
  }));
}
