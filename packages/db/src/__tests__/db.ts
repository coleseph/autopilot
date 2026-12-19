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

export type Role = 'autopilot_app' | 'autopilot_worker' | 'autopilot_analytics';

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
