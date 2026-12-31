/**
 * T-865: runs app_posting_auto_clear the way support does, under system scope posting_review, on a
 * pool connection. Tests only: the scope is set here because no data-access role may run the clear.
 */
import type pg from 'pg';

export async function clearPostingFlagForTest(pool: pg.Pool, jobId: string): Promise<void> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT set_config('app.system_scope', 'posting_review', true)");
    await c.query('SELECT app_posting_auto_clear($1)', [jobId]);
    await c.query('COMMIT');
  } finally {
    c.release();
  }
}
