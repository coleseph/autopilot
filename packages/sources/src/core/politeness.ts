/**
 * Per-host politeness (T-301 AC 2, TM-DSC-04, AB-04).
 *
 * A HostLimiter caps concurrent requests per host and spaces request starts by
 * at least `minIntervalMs`, however many callers (users, boards) share the host.
 * A 429 or 503 pauses the host for Retry-After, or an exponential backoff when
 * the server gives none. Starts are granted strictly in arrival order per host.
 */
import { FetchPolicyError } from './net-policy.js';
import type { Fetcher, FetchRequest, FetchResult } from './fetcher.js';

export interface HostPolicy {
  readonly maxConcurrent: number;
  readonly minIntervalMs: number;
}

export const DEFAULT_HOST_POLICY: HostPolicy = { maxConcurrent: 2, minIntervalMs: 1000 };

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) =>
    new Promise((resolve) => {
      setTimeout(resolve, ms);
    }),
};

interface HostState {
  active: number;
  nextStart: number;
  pausedUntil: number;
  failures: number;
  gate: Promise<void>;
  readonly waiting: (() => void)[];
}

export const BACKOFF_BASE_MS = 30_000;
export const BACKOFF_MAX_MS = 3_600_000;

/**
 * How a caller waits for a host (T-823): `signal` ends the wait when the refresh is abandoned, and
 * `deadlineAtMs` (on the limiter's clock) is when the refresh's own deadline runs out.
 */
export interface WaitOptions {
  readonly signal?: AbortSignal | undefined;
  readonly deadlineAtMs?: number | undefined;
}

/**
 * The host cannot be asked in time: it is over its hourly cap or paused (`retryAtMs` is when it
 * opens again), or the caller stopped waiting (`waiting`: its refresh was abandoned while it stood
 * in line). Never a failure of the board: the scheduler gives the board back with a due time.
 */
export class HostBudgetExhausted extends Error {
  constructor(
    readonly reason: 'hourly_cap' | 'paused' | 'waiting',
    readonly retryAtMs: number,
  ) {
    super(`host budget ${reason}`);
    this.name = 'HostBudgetExhausted';
  }
}

/** A board whose refresh was abandoned in the line is due again after this long. */
export const ABANDONED_RETRY_MS = 60_000;

/** Throws when the host only opens (`untilMs`) after the refresh's deadline: waiting is pointless. */
export function leaveIfLate(untilMs: number, opts: WaitOptions): void {
  if (opts.deadlineAtMs !== undefined && untilMs > opts.deadlineAtMs) {
    throw new HostBudgetExhausted('paused', untilMs);
  }
}

/**
 * Waits for `p`, but leaves at once when the signal aborts: the caller's refresh is over, so it
 * must not keep its place in line, spend budget or send anything.
 */
export function waitOrLeave<T>(p: Promise<T>, clock: Clock, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return p;
  const left = () => new HostBudgetExhausted('waiting', clock.now() + ABANDONED_RETRY_MS);
  if (signal.aborted) return Promise.reject(left());
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(left());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err instanceof Error ? err : new Error('wait failed'));
      },
    );
  });
}

export class HostLimiter {
  private readonly hosts = new Map<string, HostState>();

  constructor(
    private readonly policy: HostPolicy = DEFAULT_HOST_POLICY,
    private readonly clock: Clock = systemClock,
    private readonly overrides: Readonly<Record<string, HostPolicy>> = {},
  ) {}

  private state(host: string): HostState {
    let s = this.hosts.get(host);
    if (!s) {
      s = {
        active: 0,
        nextStart: 0,
        pausedUntil: 0,
        failures: 0,
        gate: Promise.resolve(),
        waiting: [],
      };
      this.hosts.set(host, s);
    }
    return s;
  }

  private policyFor(host: string): HostPolicy {
    return this.overrides[host] ?? this.policy;
  }

  /** Waits for a free slot; a caller that leaves hands a wake-up it received on to the next. */
  private async freeSlot(s: HostState, max: number, signal?: AbortSignal): Promise<void> {
    while (s.active >= max) {
      let wake: () => void = () => undefined;
      const woken = new Promise<void>((resolve) => {
        wake = resolve;
      });
      s.waiting.push(wake);
      try {
        await waitOrLeave(woken, this.clock, signal);
      } catch (err) {
        const at = s.waiting.indexOf(wake);
        if (at >= 0) s.waiting.splice(at, 1);
        else s.waiting.shift()?.();
        throw err;
      }
    }
  }

  private async acquire(host: string, opts: WaitOptions): Promise<void> {
    const s = this.state(host);
    const policy = this.policyFor(host);
    const previous = s.gate;
    let open = (): void => undefined;
    const mine = new Promise<void>((resolve) => {
      open = resolve;
    });
    // Whoever comes next waits for everyone before this caller too, so a caller that leaves the
    // line early (T-823) never lets its successor overtake the ones still ahead.
    s.gate = previous.then(() => mine);
    try {
      await waitOrLeave(previous, this.clock, opts.signal);
      await this.freeSlot(s, policy.maxConcurrent, opts.signal);
      for (;;) {
        const until = Math.max(s.nextStart, s.pausedUntil);
        const wait = until - this.clock.now();
        if (wait <= 0) break;
        leaveIfLate(until, opts);
        await waitOrLeave(this.clock.sleep(wait), this.clock, opts.signal);
      }
      s.active += 1;
      s.nextStart = this.clock.now() + policy.minIntervalMs;
    } finally {
      open();
    }
  }

  private release(host: string): void {
    const s = this.state(host);
    s.active -= 1;
    s.waiting.shift()?.();
  }

  /** Runs fn once the host has a free slot and its interval has passed. */
  async run<T>(host: string, fn: () => Promise<T>, opts: WaitOptions = {}): Promise<T> {
    await this.acquire(host, opts);
    try {
      return await fn();
    } finally {
      this.release(host);
    }
  }

  /** Pauses the host. With no delay given, backs off exponentially per consecutive failure. */
  backoff(host: string, retryAfterMs?: number): number {
    const s = this.state(host);
    s.failures += 1;
    const exp = Math.min(BACKOFF_BASE_MS * 2 ** (s.failures - 1), BACKOFF_MAX_MS);
    const ms = Math.min(retryAfterMs ?? exp, BACKOFF_MAX_MS);
    s.pausedUntil = Math.max(s.pausedUntil, this.clock.now() + ms);
    return ms;
  }

  succeeded(host: string): void {
    this.state(host).failures = 0;
  }

  pausedUntil(host: string): number {
    return this.state(host).pausedUntil;
  }
}

/** Parses Retry-After (delta-seconds or HTTP date) into milliseconds from now. */
export function parseRetryAfter(value: string | undefined, now: number): number | undefined {
  if (value === undefined) return undefined;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  const at = Date.parse(v);
  if (Number.isNaN(at)) return undefined;
  return Math.max(0, at - now);
}

const THROTTLED = new Set([429, 503]);

/** Wraps a fetcher so every request goes through the host limiter. */
export function politeFetcher(
  fetcher: Fetcher,
  limiter: HostLimiter,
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
      limiter.backoff(host, parseRetryAfter(res.headers['retry-after'], clock.now()));
    } else if (res.status < 500) {
      limiter.succeeded(host);
    } else {
      limiter.backoff(host);
    }
    return res;
  };
}
