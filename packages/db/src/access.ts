/**
 * The database facade apps and workers use (T-102). It exposes transactions
 * only; there is no raw pool or query method outside this package.
 */
import { createDatabase, createPool, type PoolOptions } from './client.js';
import { listenOutboxOn, type ListenOptions, type OutboxListener } from './outbox-listen.js';
import {
  withSystemTx,
  withSystemTxIfAny,
  withUserTx,
  type PollingTxRequest,
  withGlobalReadTx,
  withOpsTx,
  type OpsTxRequest,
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
  /** Read-only and user-less, for global tables such as `feature_flags`. */
  withGlobalReadTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  /**
   * Holds one pooled connection on `LISTEN outbox_ready` (T-711) and calls `onReady` when rows
   * are enqueued. Optional: a facade without it (tests, fakes) is polled only.
   */
  listenOutbox?(options: ListenOptions): Promise<OutboxListener>;
  close(): Promise<void>;
}

/** The operator CLIs' facade: connect as `autopilot_ops_login` (T-510 CO-8). */
export interface OpsDataAccess {
  withOpsTx<T>(request: OpsTxRequest, fn: (tx: Tx) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function createOpsDataAccess(options: PoolOptions): OpsDataAccess {
  const pool = createPool(options);
  const db = createDatabase(pool);
  return {
    withOpsTx: (request, fn) => withOpsTx(db, request, fn),
    close: () => pool.end(),
  };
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
    withSystemTxIfAny: (request, fn, count) => withSystemTxIfAny(db, request, fn, count),
    withGlobalReadTx: (fn) => withGlobalReadTx(db, fn),
    listenOutbox: (options) => listenOutboxOn(pool, options),
    close: () => pool.end(),
    ping: async () => {
      await pool.query('select 1');
    },
  };
}
