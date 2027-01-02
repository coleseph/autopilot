/**
 * The database facade apps and workers use (T-102). It exposes transactions
 * only; there is no raw pool or query method outside this package.
 */
import { createDatabase, createPool, type PoolOptions } from './client.js';
import {
  CRAWL_CHANNEL,
  listenOutboxOn,
  type ListenOptions,
  type OutboxListener,
} from './outbox-listen.js';
import {
  withSystemTx,
  withSystemTxIfAny,
  withUserTx,
  type PollingTxRequest,
  withGlobalReadTx,
  withClaimTx,
  withGuestTx,
  withStartCountTx,
  withOpsTx,
  type OpsTxRequest,
  type SystemTxRequest,
  type SystemTxRole,
  type Tx,
  type UserTxRole,
  employerSignIn,
  withEmployerTx,
  withListingTx,
  withVerifierTx,
  type EmployerScope,
  type EmployerSignInInput,
} from './tx.js';
import type { OrgRole } from '@autopilot/contracts';
import { importTitleCatalog, type ImportResult } from './seed/titles/import.js';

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
  /** Holds one connection on `LISTEN crawl_due` (T-950 §D2): a lane loop wakes when a board may be due. */
  listenCrawlDue?(options: Omit<ListenOptions, 'channel'>): Promise<OutboxListener>;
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
  /** One visitor without an account (T-863). Only the API's login may become the role. */
  withGuestTx<T>(guestId: string, fn: (tx: Tx) => Promise<T>): Promise<T>;
  /** A visitor's row becomes a user's profile, in one transaction (T-869). Null: there was no row. */
  withClaimTx<S, T>(
    ids: { readonly guestId: string; readonly userId: string },
    take: (tx: Tx) => Promise<S | null>,
    write: (tx: Tx, taken: S) => Promise<T>,
  ): Promise<T | null>;
  /** Read-only, as `autopilot_start_count`: counts of open roles for the start page (T-865). */
  withStartCountTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  /** Loads the curated job title list (T-989); the tables are global and hold no user data. */
  loadTitleCatalog(): Promise<ImportResult>;
  /** `select 1` on a pooled connection; rejects when the database is unreachable. */
  ping(): Promise<void>;
}

export interface DataAccessOptions extends PoolOptions {
  /**
   * The role user transactions run as. Workers connect as members of `autopilot_worker` and
   * cannot become `autopilot_app`, so their composition roots pass `autopilot_worker`. Default:
   * `autopilot_app` (the API).
   */
  readonly userRole?: UserTxRole;
  /**
   * The role system transactions run as. The API connects as a member of `autopilot_app` only and
   * passes `autopilot_api_system` (migration 0084), which can use only API_SYSTEM_SCOPES. Default:
   * `autopilot_worker`.
   */
  readonly systemRole?: SystemTxRole;
}

export function createDataAccess(options: DataAccessOptions): DataAccessHandle {
  const pool = createPool(options);
  const db = createDatabase(pool);
  const userRole = options.userRole ?? 'autopilot_app';
  const systemRole = options.systemRole ?? 'autopilot_worker';
  return {
    withUserTx: (userId, fn) => withUserTx(db, userId, fn, userRole),
    withSystemTx: (request, fn) => withSystemTx(db, request, fn, systemRole),
    withSystemTxIfAny: (request, fn, count) =>
      withSystemTxIfAny(db, request, fn, count, systemRole),
    withGlobalReadTx: (fn) => withGlobalReadTx(db, fn, userRole),
    withGuestTx: (guestId, fn) => withGuestTx(db, guestId, fn),
    withClaimTx: (ids, take, write) => withClaimTx(db, ids, take, write),
    withStartCountTx: (fn) => withStartCountTx(db, fn),
    listenOutbox: (options) => listenOutboxOn(pool, options),
    listenCrawlDue: (options) => listenOutboxOn(pool, { ...options, channel: CRAWL_CHANNEL }),
    close: () => pool.end(),
    ping: async () => {
      await pool.query('select 1');
    },
    loadTitleCatalog: () => importTitleCatalog(pool),
  };
}

/**
 * The employer API process's facade (T-965 D6): connect as `autopilot_employer_login`, which can
 * only become `autopilot_employer`. Employer transactions and sign-in only; no candidate one.
 */
export interface EmployerDataAccess {
  withEmployerTx<T>(
    scope: EmployerScope,
    fn: (tx: Tx, role: OrgRole | null) => Promise<T>,
  ): Promise<T>;
  signIn(input: EmployerSignInInput): Promise<string | null>;
  ping(): Promise<void>;
  close(): Promise<void>;
}

export function createEmployerDataAccess(options: PoolOptions): EmployerDataAccess {
  const pool = createPool(options);
  const db = createDatabase(pool);
  return {
    withEmployerTx: (scope, fn) => withEmployerTx(db, scope, fn),
    signIn: (input) => employerSignIn(db, input),
    close: () => pool.end(),
    ping: async () => {
      await pool.query('select 1');
    },
  };
}

/**
 * One loop of the employer worker (T-966, T-968): a pool of its own, connected as the one login that can
 * become the loop's role. There is no transaction here for any other role, employer or candidate.
 */
export interface EmployerWorkerDataAccess {
  readonly withTx: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
  ping(): Promise<void>;
  close(): Promise<void>;
}

export function createEmployerWorkerDataAccess(
  role: 'listing' | 'verifier',
  options: PoolOptions,
): EmployerWorkerDataAccess {
  const pool = createPool(options);
  const db = createDatabase(pool);
  const run = role === 'listing' ? withListingTx : withVerifierTx;
  return {
    withTx: (fn) => run(db, fn),
    close: () => pool.end(),
    ping: async () => {
      await pool.query('select 1');
    },
  };
}
