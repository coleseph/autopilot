/**
 * The database facade apps and workers use (T-102). It exposes transactions
 * only; there is no raw pool or query method outside this package.
 */
import { createDatabase, createPool, type PoolOptions } from './client.js';
import { withSystemTx, withUserTx, type SystemTxRequest, type Tx } from './tx.js';

export interface DataAccess {
  withUserTx<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T>;
  withSystemTx<T>(request: SystemTxRequest, fn: (tx: Tx) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** What a composition root holds: the facade plus a liveness probe for /readyz (T-701). */
export interface DataAccessHandle extends DataAccess {
  /** `select 1` on a pooled connection; rejects when the database is unreachable. */
  ping(): Promise<void>;
}

export function createDataAccess(options: PoolOptions): DataAccessHandle {
  const pool = createPool(options);
  const db = createDatabase(pool);
  return {
    withUserTx: (userId, fn) => withUserTx(db, userId, fn),
    withSystemTx: (request, fn) => withSystemTx(db, request, fn),
    close: () => pool.end(),
    ping: async () => {
      await pool.query('select 1');
    },
  };
}
