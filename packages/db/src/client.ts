/**
 * Connection helpers (T-101). Request code never uses a raw pool; it goes
 * through withUserTx (T-102), which sets app.user_id per transaction.
 */
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema/index.js';

export type Schema = typeof schema;
export type Database = NodePgDatabase<Schema>;

export interface PoolOptions {
  readonly connectionString: string;
  readonly max?: number;
  readonly applicationName?: string;
  /** Called with the SQLSTATE code (never the message) when an idle client dies. Wire to the redacting logger; defaults to a no-op. */
  readonly onIdleError?: (code: string | undefined) => void;
}

export function createPool(options: PoolOptions): pg.Pool {
  const pool = new pg.Pool({
    connectionString: options.connectionString,
    max: options.max ?? 10,
    application_name: options.applicationName ?? 'autopilot',
  });
  // An idle client can be terminated by the server (failover, admin command, forced DROP DATABASE).
  // pg emits that as a pool 'error'; without a listener it becomes an uncaught exception that kills
  // the process or fails a test run. The pool discards the dead client and reconnects on demand.
  pool.on('error', (err: Error & { code?: string }) => {
    options.onIdleError?.(typeof err.code === 'string' ? err.code : undefined);
  });
  return pool;
}

export function createDatabase(pool: pg.Pool): Database {
  return drizzle(pool, { schema });
}
