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

  private async acquire(host: string): Promise<void> {
    const s = this.state(host);
    const policy = this.policyFor(host);
    const previous = s.gate;
    let open = (): void => undefined;
    s.gate = new Promise((resolve) => {
      open = resolve;
    });
    await previous;
    try {
      while (s.active >= policy.maxConcurrent) {
        await new Promise<void>((resolve) => s.waiting.push(resolve));
      }
      for (;;) {
        const wait = Math.max(s.nextStart, s.pausedUntil) - this.clock.now();
        if (wait <= 0) break;
        await this.clock.sleep(wait);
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
  async run<T>(host: string, fn: () => Promise<T>): Promise<T> {
    await this.acquire(host);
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
    const res = await limiter.run(host, () => fetcher(req, signal));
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
