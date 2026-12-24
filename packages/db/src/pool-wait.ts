/**
 * Pool acquire wait (T-806 F-31). A request that cannot get a connection within the configured
 * wait fails fast with a typed `unavailable` error (HTTP 503 at the API) instead of queueing until
 * the 30 s request timeout, and every acquire reports how long it waited. The observer is the data
 * layer's hook for the metric: packages/observability installs it (the same pattern as
 * review-ready.ts), so this package never imports the metrics library.
 */
import { AppError } from '@autopilot/contracts';
import type pg from 'pg';

export type PoolWaitOutcome = 'ok' | 'timeout';
export type PoolWaitObserver = (outcome: PoolWaitOutcome, waitMs: number) => void;

let observer: PoolWaitObserver | null = null;

/** Installs (or with null, removes) the one observer. */
export function observePoolWait(fn: PoolWaitObserver | null): void {
  observer = fn;
}

/** Longest a caller waits for a pooled connection unless the options say otherwise. */
export const DEFAULT_ACQUIRE_TIMEOUT_MS = 10_000;

/** node-postgres' message when `connectionTimeoutMillis` runs out. */
const TIMEOUT_MESSAGE = 'timeout exceeded when trying to connect';

export function isAcquireTimeout(err: unknown): boolean {
  return err instanceof Error && err.message === TIMEOUT_MESSAGE;
}

/** The error a caller sees when the pool could not hand out a connection in time. */
export function poolExhausted(): AppError {
  return new AppError('unavailable', 'The database is busy, try again shortly');
}

/**
 * Wraps `pool.connect()` (the promise form every transaction uses) to time the wait and to turn the
 * driver's timeout into the typed error. The callback form, which `pool.query` uses inside the
 * driver, passes through untouched.
 */
export function instrumentAcquire(
  pool: pg.Pool,
  now: () => number = performance.now.bind(performance),
): void {
  const connect = pool.connect.bind(pool) as (...args: unknown[]) => unknown;
  (pool as unknown as { connect: (...args: unknown[]) => unknown }).connect = (...args) => {
    if (args.length > 0) return connect(...args);
    const started = now();
    return (connect() as Promise<pg.PoolClient>).then(
      (client) => {
        observer?.('ok', now() - started);
        return client;
      },
      (err: unknown) => {
        if (!isAcquireTimeout(err)) throw err;
        observer?.('timeout', now() - started);
        throw poolExhausted();
      },
    );
  };
}
