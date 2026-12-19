/** Throwaway databases for integration tests (real Postgres 16 + pgvector). */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { createPool } from '../client.js';
import { runMigrations } from '../migrate.js';

export const DATABASE_URL = process.env['DATABASE_URL'];

export interface TestDatabase {
  readonly pool: pg.Pool;
  readonly name: string;
  drop(): Promise<void>;
}

function withDatabase(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.href;
}

export async function createTestDatabase(
  options: { migrate?: boolean } = {},
): Promise<TestDatabase> {
  if (DATABASE_URL === undefined) throw new Error('DATABASE_URL is not set');
  const name = `autopilot_t_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
  const admin = new pg.Client({ connectionString: DATABASE_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const pool = createPool({ connectionString: withDatabase(DATABASE_URL, name), max: 4 });
  if (options.migrate !== false) await runMigrations(pool);
  return {
    pool,
    name,
    drop: async () => {
      await pool.end();
      const c = new pg.Client({ connectionString: DATABASE_URL });
      await c.connect();
      await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await c.end();
    },
  };
}

export type Role =
  | 'autopilot_app'
  | 'autopilot_worker'
  | 'autopilot_analytics'
  | 'autopilot_support'
  | 'autopilot_breakglass';

/**
 * Runs fn in a transaction as `role` with app.user_id set, then rolls back.
 * Test-only stand-in for withUserTx (T-102).
 */
export async function asRole<T>(
  pool: pg.Pool,
  role: Role,
  userId: string | null,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL ROLE ${role}`);
    if (userId !== null) await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
    return await fn(client);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

/** Expect a query to fail with a given SQLSTATE. Uses a savepoint so the transaction survives. */
export async function sqlState(
  client: pg.PoolClient,
  text: string,
  values: unknown[] = [],
): Promise<string | null> {
  await client.query('SAVEPOINT probe');
  try {
    await client.query(text, values);
    await client.query('RELEASE SAVEPOINT probe');
    return null;
  } catch (err) {
    await client.query('ROLLBACK TO SAVEPOINT probe');
    return (err as { code?: string }).code ?? 'unknown';
  }
}

/**
 * Test-only: creates an application already in `state` (T-107). New rows may start only in an
 * initial state, so this inserts a queued row and then moves it the way applyTransition does
 * (flag + matching application_events row in one transaction), with event `test_seed`.
 */
/** Test-only snapshot with opaque answers, so an application may enter `submitted` (T-411). */
export async function insertTestSnapshot(
  db: { query: (text: string, values: unknown[]) => Promise<unknown> },
  userId: string,
  applicationId: string,
): Promise<void> {
  await db.query(
    "INSERT INTO application_snapshots (user_id, application_id, enc_answers, answers_digest, submitted_at, attempt) SELECT $1, $2, '\\x00', 'test', now(), 1 + count(*) FROM application_events WHERE application_id = $2 AND event = 'undo_observed_submit' ON CONFLICT DO NOTHING",
    [userId, applicationId],
  );
}

export async function seedApplication(
  pool: pg.Pool,
  row: {
    userId: string;
    state: string;
    profileId?: string;
    lane?: string;
    submittedAt?: Date;
  },
): Promise<string> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<{ id: string }>(
      "INSERT INTO applications (user_id, profile_id, lane, ats, state) VALUES ($1, $2, $3, 'greenhouse', 'queued') RETURNING id",
      [row.userId, row.profileId ?? null, row.lane ?? null],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('seedApplication: insert returned no row');
    if (row.state === 'submitted') await insertTestSnapshot(client, row.userId, id);
    if (row.state !== 'queued') {
      await client.query("SELECT set_config('app.state_transition', $1, true)", [id]);
      await client.query('UPDATE applications SET state = $2, submitted_at = $3 WHERE id = $1', [
        id,
        row.state,
        row.submittedAt ?? null,
      ]);
      await client.query(
        "INSERT INTO application_events (user_id, application_id, from_state, to_state, event, actor) VALUES ($1, $2, 'queued', $3, 'test_seed', 'system')",
        [row.userId, id, row.state],
      );
    }
    await client.query('COMMIT');
    return id;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/** Test-only terms flags for job rows (T-301: every job row must carry them). */
export const TEST_TERMS_FLAGS = {
  v: 1,
  source: 'test_source',
  access: 'public_api',
  automatedApply: 'allowed',
  attributionRequired: false,
  rawRetentionDays: 90,
  reviewedAt: '2026-12-19',
} as const;
