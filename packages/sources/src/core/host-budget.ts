/**
 * Shared per-host politeness across every worker (T-714 §2, AB-04, TM-DSC-04).
 *
 * The in-process HostLimiter caps local concurrency and keeps arrival order. SharedHostLimiter adds
 * a budget that all workers draw from, kept in the shared store (Valkey in production):
 *
 * 1. Pause: a host paused by any worker (429, 503) waits until the pause ends, or is deferred when
 *    the pause is more than `maxPauseWaitMs` away.
 * 2. Hourly cap: one counter per host and clock hour. Over the cap, the request is deferred to the
 *    next hour (HostBudgetExhausted); the board's failure count is not touched.
 * 3. Rate slot: one counter per host and fixed window. Within `perWindow`, start; otherwise sleep to
 *    the next window plus jitter and try again.
 *
 * Fails closed: any store error becomes HostBudgetUnavailable, and nothing is fetched. It never
 * falls back to per-process limits, which would multiply the rate by the number of workers.
 * The port has no Valkey import; workers pass a `KvStore` wrapped with the `crawl:` key prefix.
 */
import { FetchPolicyError } from './net-policy.js';
import type { Fetcher, FetchRequest, FetchResult } from './fetcher.js';
import {
  HostBudgetExhausted,
  leaveIfLate,
  parseRetryAfter,
  systemClock,
  waitOrLeave,
  type Clock,
  type HostLimiter,
  type WaitOptions,
} from './politeness.js';

export { HostBudgetExhausted };

/** The subset of the shared KvStore the budget uses (same semantics as `KvStore`). */
export interface HostBudgetStore {
  hit(key: string, windowMs: number): Promise<{ count: number; ttlMs: number }>;
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
}

/** A host's shared budget: at most `perWindow` starts per fixed `windowMs`, `perHour` an hour. */
export interface HostBudget {
  readonly windowMs: number;
  readonly perWindow: number;
  readonly perHour: number;
}

export const HOUR_MS = 3_600_000;
/** A Retry-After longer than this is clamped: the host is retried after a day at the latest. */
export const MAX_PAUSE_MS = 24 * HOUR_MS;
/** A start waits for a shared pause at most this long; beyond it the board is deferred. */
export const DEFAULT_MAX_PAUSE_WAIT_MS = 5 * 60_000;

/** The shared store could not be read or written. Nothing is fetched (fail closed). */
export class HostBudgetUnavailable extends Error {
  constructor() {
    super('host budget unavailable');
    this.name = 'HostBudgetUnavailable';
  }
}

export interface SharedHostLimiterOptions {
  readonly store: HostBudgetStore;
  readonly budgetFor: (host: string) => HostBudget;
  readonly clock?: Clock;
  readonly maxPauseWaitMs?: number;
  /** Extra wait after a full window, 0 to 100 ms by default, so workers don't retry in step. */
  readonly jitterMs?: () => number;
  /** Called once per store failure, with no key, host or value. */
  readonly onUnavailable?: () => void;
  /**
   * Called after each admitted start with the host's use of its hourly cap (T-714 §6.4), for the
   * `crawl.host.budget_used` metric. Host names here are public job-board hosts (S0).
   */
  readonly onAdmit?: (host: string, usedThisHour: number, perHour: number) => void;
}

const pauseKey = (host: string) => `pause:${host}`;
const hourKey = (host: string, hour: number) => `h:${host}:${hour}`;
// windowMs is in the key so workers that disagree on a host's window (one has its Crawl-delay
// cached, one not yet) never count against the same slot.
const slotKey = (host: string, windowMs: number, window: number) =>
  `s:${host}:${String(windowMs)}:${String(window)}`;

export class SharedHostLimiter {
  private readonly store: HostBudgetStore;
  private readonly budgetFor: (host: string) => HostBudget;
  private readonly clock: Clock;
  private readonly maxPauseWaitMs: number;
  private readonly jitterMs: () => number;
  private readonly onUnavailable: () => void;
  private readonly onAdmit: (host: string, usedThisHour: number, perHour: number) => void;

  constructor(
    private readonly local: HostLimiter,
    opts: SharedHostLimiterOptions,
  ) {
    this.store = opts.store;
    this.budgetFor = opts.budgetFor;
    this.clock = opts.clock ?? systemClock;
    this.maxPauseWaitMs = opts.maxPauseWaitMs ?? DEFAULT_MAX_PAUSE_WAIT_MS;
    this.jitterMs = opts.jitterMs ?? (() => Math.floor(Math.random() * 101));
    this.onUnavailable = opts.onUnavailable ?? (() => undefined);
    this.onAdmit = opts.onAdmit ?? (() => undefined);
  }

  private async call<T>(op: () => Promise<T>): Promise<T> {
    try {
      return await op();
    } catch {
      this.onUnavailable();
      throw new HostBudgetUnavailable();
    }
  }

  private async waitForPause(host: string, opts: WaitOptions): Promise<void> {
    for (;;) {
      const raw = await this.call(() => this.store.get(pauseKey(host)));
      const until = raw === null ? 0 : Number(raw);
      const wait = Number.isFinite(until) ? until - this.clock.now() : 0;
      if (wait <= 0) return;
      if (wait > this.maxPauseWaitMs) throw new HostBudgetExhausted('paused', until);
      // T-823: a pause that outlasts the refresh's deadline is a deferral, never a failure.
      leaveIfLate(until, opts);
      await waitOrLeave(this.clock.sleep(wait), this.clock, opts.signal);
    }
  }

  /** Throws HostBudgetUnavailable when the store does not answer, so a tick claims nothing. */
  async ready(): Promise<void> {
    await this.call(() => this.store.get('ready'));
  }

  /**
   * Waits until the shared budget admits one request start for `host`. The rate slot is taken
   * first and the hourly count last, so a caller that leaves while it waits (T-823) spends nothing.
   */
  async admit(host: string, opts: WaitOptions = {}): Promise<void> {
    const budget = this.budgetFor(host);
    await this.waitForPause(host, opts);
    for (;;) {
      const t = this.clock.now();
      const window = Math.floor(t / budget.windowMs);
      const hour = Math.floor(t / HOUR_MS);
      const slot = await this.call(() =>
        this.store.hit(slotKey(host, budget.windowMs, window), budget.windowMs),
      );
      if (slot.count <= budget.perWindow) {
        const used = await this.call(() => this.store.hit(hourKey(host, hour), HOUR_MS));
        if (used.count > budget.perHour) {
          throw new HostBudgetExhausted('hourly_cap', (hour + 1) * HOUR_MS);
        }
        this.onAdmit(host, used.count, budget.perHour);
        return;
      }
      const opens = (window + 1) * budget.windowMs;
      leaveIfLate(opens, opts);
      await waitOrLeave(this.clock.sleep(opens - t + this.jitterMs()), this.clock, opts.signal);
    }
  }

  /** Runs fn under the local limiter (concurrency, order) and the shared budget. */
  run<T>(host: string, fn: () => Promise<T>, opts: WaitOptions = {}): Promise<T> {
    return this.local.run(
      host,
      async () => {
        await this.admit(host, opts);
        return fn();
      },
      opts,
    );
  }

  /**
   * Pauses the host for every worker. Retry-After wins when the server sends it (clamped to a day);
   * otherwise the local exponential backoff. An existing longer pause is kept.
   */
  async backoff(host: string, retryAfterMs?: number): Promise<number> {
    const localMs = this.local.backoff(host, retryAfterMs);
    const ms = retryAfterMs === undefined ? localMs : Math.min(retryAfterMs, MAX_PAUSE_MS);
    const until = this.clock.now() + ms;
    const raw = await this.call(() => this.store.get(pauseKey(host)));
    const current = raw === null ? 0 : Number(raw);
    if (!(Number.isFinite(current) && current >= until)) {
      await this.call(() =>
        this.store.set(pauseKey(host), String(until), Math.ceil(ms / 1000) + 1),
      );
    }
    return ms;
  }

  succeeded(host: string): void {
    this.local.succeeded(host);
  }
}

const THROTTLED = new Set([429, 503]);

/** Like politeFetcher, but every request start draws from the shared budget (T-714). */
export function sharedPoliteFetcher(
  fetcher: Fetcher,
  limiter: SharedHostLimiter,
  clock: Clock = systemClock,
): Fetcher {
  return async (req: FetchRequest, signal?: AbortSignal): Promise<FetchResult> => {
    let host: string;
    try {
      host = new URL(req.url).hostname.toLowerCase();
    } catch {
      throw new FetchPolicyError('host_not_allowed', 'not a valid absolute URL');
    }
    const res = await limiter.run(host, () => fetcher(req, signal), {
      signal,
      deadlineAtMs: req.deadlineAtMs,
    });
    if (THROTTLED.has(res.status)) {
      await limiter.backoff(host, parseRetryAfter(res.headers['retry-after'], clock.now()));
    } else if (res.status < 500) {
      limiter.succeeded(host);
    } else {
      await limiter.backoff(host);
    }
    return res;
  };
}
