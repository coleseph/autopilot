/**
 * The cap on runner attempts at once per hiring system (T-759 AC 3). An attempt runs only while
 * it holds one of the system's places in `auto_runner_slots`; there are exactly as many places as
 * the cap, so the cap holds whatever launches at the same moment.
 *
 * - `takeRunnerSlot` locks one free place with FOR UPDATE SKIP LOCKED: two transactions never see
 *   the same place as free, and neither waits for the other. No free place returns false and
 *   changes nothing.
 * - A place frees itself at `held_until` (the attempt token's own lifetime), so a worker that died
 *   holding one cannot lower the cap for good.
 * - Call both inside the worker's transaction. The table has no user column and no user data.
 */
import { sql } from 'drizzle-orm';
import { ATTEMPT_TTL_SECONDS } from './auto-attempts.js';
import type { Tx } from './tx.js';

/** Takes a place for the attempt; false when the system is at its cap. */
export async function takeRunnerSlot(tx: Tx, vendor: string, attemptId: string): Promise<boolean> {
  const taken = await tx.execute<{ slot: number }>(sql`
    UPDATE auto_runner_slots s
       SET attempt_id = ${attemptId}::uuid,
           held_until = now() + make_interval(secs => ${ATTEMPT_TTL_SECONDS})
     WHERE (s.vendor, s.slot) = (
       SELECT f.vendor, f.slot FROM auto_runner_slots f
        WHERE f.vendor = ${vendor} AND (f.attempt_id IS NULL OR f.held_until <= now())
        ORDER BY f.slot
        LIMIT 1
        FOR UPDATE SKIP LOCKED)
    RETURNING s.slot`);
  return taken.rows.length === 1;
}

/** Gives the attempt's place back. Idempotent: an attempt that holds none changes nothing. */
export async function freeRunnerSlot(tx: Tx, attemptId: string): Promise<void> {
  await tx.execute(sql`
    UPDATE auto_runner_slots SET attempt_id = NULL, held_until = NULL
     WHERE attempt_id = ${attemptId}::uuid`);
}

/** Places in use right now on one system: for the test at the cap and the pilot's record. */
export async function runnerSlotsInUse(tx: Tx, vendor: string): Promise<number> {
  const r = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM auto_runner_slots
     WHERE vendor = ${vendor} AND attempt_id IS NOT NULL AND held_until > now()`);
  return r.rows[0]?.n ?? 0;
}
