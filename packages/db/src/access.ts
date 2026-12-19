/**
 * The database facade apps and workers use (T-102). It exposes transactions
 * only; there is no raw pool or query method outside this package.
 */
import { createDatabase, createPool, type PoolOptions } from './client.js';
import {
  withSystemTx,
  withSystemTxIfAny,
  withUserTx,
  type PollingTxRequest,
  type SystemTxRequest,
  type Tx,
} from './tx.js';

export interface DataAccess {
  withUserTx<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T>;
  withSystemTx<T>(request: SystemTxRequest, fn: (tx: Tx) => Promise<T>): Promise<T>;
  /** Audited only when `count(result) > 0` (polling claims; T-711). */
  withSystemTxIfAny<T>(
    request: PollingTxRequest,
    fn: (tx: Tx) => Promise<T>,
    count: (result: T) => number,
  ): Promise<T>;
  close(): Promise<void>;
}

export function createDataAccess(options: PoolOptions): DataAccess {
  const pool = createPool(options);
  const db = createDatabase(pool);
  return {
    withUserTx: (userId, fn) => withUserTx(db, userId, fn),
    withSystemTx: (request, fn) => withSystemTx(db, request, fn),
    withSystemTxIfAny: (request, fn, count) => withSystemTxIfAny(db, request, fn, count),
    close: () => pool.end(),
  };
}
