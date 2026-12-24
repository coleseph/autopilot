/**
 * Connection helpers (T-101). Request code never uses a raw pool; it goes
 * through withUserTx (T-102), which sets app.user_id per transaction.
 */
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { awsIamToken, parseDbUrl, type PoolAuth } from './pool-auth.js';
import { DEFAULT_ACQUIRE_TIMEOUT_MS, instrumentAcquire } from './pool-wait.js';
import * as schema from './schema/index.js';

export type Schema = typeof schema;
export type Database = NodePgDatabase<Schema>;

export interface PoolOptions {
  readonly connectionString: string;
  readonly max?: number;
  readonly applicationName?: string;
  /**
   * Longest a caller waits for a pooled connection (T-806). When the pool is exhausted the wait ends
   * with an `unavailable` AppError (503 at the API) and the pool-wait metric records a timeout. Default 10 s.
   */
  readonly acquireTimeoutMs?: number;
  /** IAM token authentication with a verified TLS connection (T-702); omit for a plain connection string. */
  readonly auth?: PoolAuth | undefined;
  /** Called with the SQLSTATE code (never the message) when an idle client dies. Wire to the redacting logger; defaults to a no-op. */
  readonly onIdleError?: (code: string | undefined) => void;
}

function iamPoolConfig(
  connectionString: string,
  auth: PoolAuth,
  base: { max: number; application_name: string; connectionTimeoutMillis: number },
): pg.PoolConfig {
  const { host, port, user, database } = parseDbUrl(connectionString);
  const token = auth.iam.token ?? awsIamToken;
  return {
    ...base,
    host,
    port,
    user,
    database,
    // Asked for on every new connection, so a token never outlives its 15 minutes in a long-lived pool.
    password: () => token({ hostname: host, port, username: user, region: auth.iam.region }),
    ssl: { ca: auth.sslCa, rejectUnauthorized: true },
  };
}

export function createPool(options: PoolOptions): pg.Pool {
  const base = {
    max: options.max ?? 10,
    application_name: options.applicationName ?? 'autopilot',
    connectionTimeoutMillis: options.acquireTimeoutMs ?? DEFAULT_ACQUIRE_TIMEOUT_MS,
  };
  const pool = new pg.Pool(
    options.auth === undefined
      ? { ...base, connectionString: options.connectionString }
      : iamPoolConfig(options.connectionString, options.auth, base),
  );
  // An idle client can be terminated by the server (failover, admin command, forced DROP DATABASE).
  // pg emits that as a pool 'error'; without a listener it becomes an uncaught exception that kills
  // the process or fails a test run. The pool discards the dead client and reconnects on demand.
  instrumentAcquire(pool);
  pool.on('error', (err: Error & { code?: string }) => {
    options.onIdleError?.(typeof err.code === 'string' ? err.code : undefined);
  });
  return pool;
}

export function createDatabase(pool: pg.Pool): Database {
  return drizzle(pool, { schema });
}
