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
}

export function createPool(options: PoolOptions): pg.Pool {
  const pool = new pg.Pool({
    connectionString: options.connectionString,
    max: options.max ?? 10,
    application_name: options.applicationName ?? 'autopilot',
  });
  // An idle client can be terminated by the server (failover, restart, DROP DATABASE ... FORCE,
  // idle timeout). pg emits that on the pool, and an unhandled 'error' event crashes the process.
  // The pool already discards the broken client and opens a new one on demand, so nothing to do.
  pool.on('error', () => undefined);
  return pool;
}

export function createDatabase(pool: pg.Pool): Database {
  return drizzle(pool, { schema });
}
