import type pg from 'pg';
import { insertTestSnapshot } from './db.js';

/** A new person with one application to `jobId`, sent two days ago (T-1014). Superuser pool only. */
export async function seedSentApplication(
  pool: pg.Pool,
  user: { readonly id: string; readonly email: string },
  jobId: string,
): Promise<string> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user.id,
      `wos-${user.id}`,
      user.email,
    ]);
    const { rows } = await c.query<{ id: string }>(
      "INSERT INTO applications (user_id, job_id, ats, state) VALUES ($1, $2, 'ashby', 'queued') RETURNING id",
      [user.id, jobId],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('seedSentApplication: insert returned no row');
    await insertTestSnapshot(c, user.id, id);
    // Test-only history: triggers off for this transaction (superuser).
    await c.query('SET LOCAL session_replication_role = replica');
    await c.query("UPDATE applications SET state = 'submitted' WHERE id = $1", [id]);
    await c.query(
      `INSERT INTO application_events (user_id, application_id, from_state, to_state, event, actor, created_at)
       VALUES ($1, $2, 'queued', 'submitted', 'test_seed', 'system', now() - interval '2 days')`,
      [user.id, id],
    );
    await c.query('COMMIT');
    return id;
  } catch (err) {
    await c.query('ROLLBACK');
    throw err;
  } finally {
    c.release();
  }
}
