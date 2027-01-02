/** Two calls that race for one application, in an order the test chooses (T-957). Test-only. */
import { setImmediate as yieldOnce } from 'node:timers/promises';
import type { Pool } from 'pg';

/** Until this many statements of the test database wait for a lock. */
async function waitForLocks(pool: Pool, calls: number): Promise<void> {
  const until = Date.now() + 5_000;
  while (Date.now() < until) {
    const waiting = await pool.query(
      "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
    );
    if (waiting.rowCount === calls) return;
    await yieldOnce();
  }
  throw new Error(`${String(calls)} statements should wait for a lock by now`);
}

/**
 * Two calls on two connections in a fixed order: the application's row is locked until `first` has
 * come to it and `second` waits as well. Then both go on.
 */
export async function inOrder<A, B>(
  pool: Pool,
  applicationId: string,
  first: () => Promise<A>,
  second: () => Promise<B>,
): Promise<[A, B]> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('SELECT 1 FROM applications WHERE id = $1 FOR UPDATE', [applicationId]);
    const a = first();
    await waitForLocks(pool, 1);
    const b = second();
    await waitForLocks(pool, 2);
    await c.query('COMMIT');
    return await Promise.all([a, b]);
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
}
