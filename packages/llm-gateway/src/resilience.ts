/**
 * Failure handling between the gateway and a provider (T-712 part 1, audit F-12c).
 *
 * - Error classes: every transport failure is one of `rate_limited`, `overloaded`, `transient` or
 *   `permanent` (see `classifyHttpStatus`), so a permanent 400 is never retried like a 429.
 * - Retries: only the first three classes, at most `maxAttempts` sends per call, waiting the
 *   provider's Retry-After when it gives one (up to `maxRetryAfterMs`), otherwise exponential
 *   backoff with full jitter.
 * - Breaker: consecutive `overloaded` replies open it; while open, calls fail fast with
 *   `budget_unavailable` (callers already defer on that code) without reaching the provider.
 *   After `openMs` one probe is let through: success closes it, overload re-opens it.
 * - Concurrency: a process-wide limit on in-flight provider calls; a call that cannot start
 *   within `maxQueueMs` fails as `transient`.
 */
import { LlmGatewayError, type LlmErrorCode } from './errors.js';

export type TransportErrorCode = Extract<
  LlmErrorCode,
  'rate_limited' | 'overloaded' | 'transient' | 'permanent'
>;

/** Maps an HTTP status (or none, for a network failure or timeout) to an error class. */
export function classifyHttpStatus(status: number | undefined): TransportErrorCode {
  if (status === undefined) return 'transient';
  if (status === 429) return 'rate_limited';
  if (status === 529 || status === 503) return 'overloaded';
  if (status === 408 || status === 409 || status >= 500) return 'transient';
  return 'permanent';
}

/** Retry-After as milliseconds: `retry-after-ms`, else `retry-after` in seconds or as a date. */
export function retryAfterMs(
  header: (name: string) => string | null | undefined,
  now: number = Date.now(),
): number | undefined {
  const ms = header('retry-after-ms');
  if (ms !== null && ms !== undefined && /^\d+(\.\d+)?$/.test(ms.trim())) return Number(ms);
  const value = header('retry-after');
  if (value === null || value === undefined || value.trim() === '') return undefined;
  if (/^\d+(\.\d+)?$/.test(value.trim())) return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

export interface RetryPolicy {
  /** Sends per call, first one included. */
  readonly maxAttempts: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  /** A Retry-After longer than this is not waited for: the call fails and the step retries later. */
  readonly maxRetryAfterMs: number;
}

export const DEFAULT_RETRY: RetryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 1_000,
  maxDelayMs: 8_000,
  maxRetryAfterMs: 60_000,
};

export function isRetryable(code: LlmErrorCode): boolean {
  return code === 'rate_limited' || code === 'overloaded' || code === 'transient';
}

/**
 * How long to wait before attempt `attempt + 1` (attempt counts from 1), or null to stop.
 * `random` is injectable so tests are deterministic.
 */
export function retryDelay(
  policy: RetryPolicy,
  err: LlmGatewayError,
  attempt: number,
  random: () => number = Math.random,
): number | null {
  if (!isRetryable(err.code) || attempt >= policy.maxAttempts) return null;
  if (err.retryAfterMs !== undefined) {
    return err.retryAfterMs > policy.maxRetryAfterMs ? null : err.retryAfterMs;
  }
  const cap = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (attempt - 1));
  return Math.floor(random() * cap);
}

export interface BreakerOptions {
  /** Consecutive `overloaded` results that open the breaker. */
  readonly threshold: number;
  readonly openMs: number;
}

export const DEFAULT_BREAKER: BreakerOptions = { threshold: 5, openMs: 30_000 };

export type BreakerState = 'closed' | 'open' | 'half_open';

export interface Breaker {
  /** True if a call may go to the provider now; in half-open, only one probe at a time. */
  tryAcquire(): boolean;
  /** Reports how a call that was let through ended. */
  record(outcome: 'ok' | 'overloaded' | 'other'): void;
  state(): BreakerState;
}

export function createBreaker(
  options: BreakerOptions = DEFAULT_BREAKER,
  now: () => number = Date.now,
): Breaker {
  let consecutive = 0;
  let openedAt: number | null = null;
  let probing = false;
  const state = (): BreakerState => {
    if (openedAt === null) return 'closed';
    return now() - openedAt >= options.openMs ? 'half_open' : 'open';
  };
  return {
    state,
    tryAcquire() {
      const s = state();
      if (s === 'closed') return true;
      if (s === 'open' || probing) return false;
      probing = true;
      return true;
    },
    record(outcome) {
      const wasProbe = probing;
      probing = false;
      if (outcome === 'overloaded') {
        consecutive += 1;
        if (wasProbe || consecutive >= options.threshold) openedAt = now();
        return;
      }
      if (outcome === 'ok') {
        consecutive = 0;
        openedAt = null;
        return;
      }
      // Any other failure neither counts toward overload nor proves the provider healthy; a
      // probe that ended that way lets the next call probe again.
      if (!wasProbe) consecutive = 0;
    },
  };
}

export interface Limiter {
  /** Runs `fn` once a slot is free; rejects with `transient` if none frees within `maxQueueMs`. */
  run<T>(fn: () => Promise<T>, route: string): Promise<T>;
  readonly inFlight: () => number;
}

export interface LimiterOptions {
  readonly maxConcurrent: number;
  readonly maxQueueMs: number;
}

export const DEFAULT_LIMITER: LimiterOptions = { maxConcurrent: 8, maxQueueMs: 30_000 };

export function createLimiter(options: LimiterOptions = DEFAULT_LIMITER): Limiter {
  let active = 0;
  const waiting: { start: () => void; timer: NodeJS.Timeout }[] = [];
  const release = (): void => {
    active -= 1;
    const next = waiting.shift();
    if (next !== undefined) {
      clearTimeout(next.timer);
      next.start();
    }
  };
  const acquire = (route: string): Promise<void> => {
    if (active < options.maxConcurrent) {
      active += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const entry = {
        start: () => {
          active += 1;
          resolve();
        },
        timer: setTimeout(() => {
          const i = waiting.indexOf(entry);
          if (i >= 0) waiting.splice(i, 1);
          reject(
            new LlmGatewayError('transient', 'too many model calls in flight; try again', route),
          );
        }, options.maxQueueMs),
      };
      entry.timer.unref();
      waiting.push(entry);
    });
  };
  return {
    inFlight: () => active,
    async run(fn, route) {
      await acquire(route);
      try {
        return await fn();
      } finally {
        release();
      }
    },
  };
}
