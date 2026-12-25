/** Per-host politeness under load (T-301 AC 2, TM-DSC-04, AB-04). */
import { describe, expect, it } from 'vitest';
import type { Fetcher } from '../fetcher.js';
import { HostLimiter, parseRetryAfter, politeFetcher, type Clock } from '../politeness.js';

/** Yields `n` macrotasks: scrambles interleavings without reading a clock (T-814). */
const yieldTimes = async (n: number) => {
  for (let i = 0; i < n; i += 1) await new Promise<void>((r) => setImmediate(r));
};

describe('HostLimiter load test', () => {
  it('never exceeds the per-host rate or concurrency with 300 concurrent callers on 3 hosts', async () => {
    const policy = { maxConcurrent: 2, minIntervalMs: 15 };
    // One limiter and virtual clock per host (hosts are independent): real timers can fire early on a
    // loaded CI runner (a 13.7 ms gap was seen for a 15 ms policy), which says nothing about the logic.
    const makeClock = (): Clock => {
      let t = 0;
      return {
        now: () => t,
        // Advance after a macrotask so a caller that just acquired records its start first.
        sleep: async (ms) => {
          await yieldTimes(1);
          t += ms;
        },
      };
    };
    const hosts = ['a.example.com', 'b.example.com', 'c.example.com'];
    const clocks = new Map(hosts.map((h) => [h, makeClock()]));
    const limiters = new Map(hosts.map((h) => [h, new HostLimiter(policy, clocks.get(h))]));
    const starts = new Map<string, number[]>();
    const active = new Map<string, number>();
    let peak = 0;
    const calls = Array.from({ length: 300 }, (_, i) => {
      const host = hosts[i % hosts.length] ?? 'a.example.com';
      const clock = clocks.get(host) ?? makeClock();
      return (limiters.get(host) ?? new HostLimiter(policy)).run(host, async () => {
        const now = clock.now();
        starts.set(host, [...(starts.get(host) ?? []), now]);
        const n = (active.get(host) ?? 0) + 1;
        active.set(host, n);
        peak = Math.max(peak, n);
        await yieldTimes(Math.floor(Math.random() * 3));
        active.set(host, (active.get(host) ?? 1) - 1);
      });
    });
    await Promise.all(calls);
    expect(peak).toBeLessThanOrEqual(policy.maxConcurrent);
    for (const host of hosts) {
      const s = starts.get(host) ?? [];
      expect(s).toHaveLength(100);
      for (let i = 1; i < s.length; i++) {
        expect((s[i] ?? 0) - (s[i - 1] ?? 0)).toBeGreaterThanOrEqual(policy.minIntervalMs);
      }
    }
  }, 30_000);

  it('hosts do not slow each other down', async () => {
    const limiter = new HostLimiter({ maxConcurrent: 1, minIntervalMs: 50 });
    const t0 = performance.now();
    await Promise.all(
      ['x1', 'x2', 'x3', 'x4'].map((h) => limiter.run(`${h}.example.com`, () => Promise.resolve())),
    );
    expect(performance.now() - t0).toBeLessThan(40);
  });

  it('a host-specific policy overrides the default', async () => {
    const limiter = new HostLimiter({ maxConcurrent: 1, minIntervalMs: 0 }, undefined, {
      'slow.example.com': { maxConcurrent: 1, minIntervalMs: 60 },
    });
    const t0 = performance.now();
    await limiter.run('slow.example.com', () => Promise.resolve());
    await limiter.run('slow.example.com', () => Promise.resolve());
    expect(performance.now() - t0).toBeGreaterThanOrEqual(59);
  });
});

describe('backoff', () => {
  const fixedClock = (now: number): Clock => ({ now: () => now, sleep: () => Promise.resolve() });

  it('parses Retry-After seconds and HTTP dates', () => {
    const now = Date.parse('2026-12-19T00:00:00Z');
    expect(parseRetryAfter('120', now)).toBe(120_000);
    expect(parseRetryAfter('Sat, 19 Dec 2026 00:01:00 GMT', now)).toBe(60_000);
    expect(parseRetryAfter('soon', now)).toBeUndefined();
    expect(parseRetryAfter(undefined, now)).toBeUndefined();
  });

  it('pauses a host on 429 for Retry-After, capped at an hour', async () => {
    const clock = fixedClock(1_000_000);
    const limiter = new HostLimiter({ maxConcurrent: 2, minIntervalMs: 0 }, clock);
    const inner: Fetcher = () =>
      Promise.resolve({
        status: 429,
        url: 'https://t.example.com/',
        notModified: false,
        headers: { 'retry-after': '999999' },
        body: Buffer.alloc(0),
        redirects: [],
      });
    await politeFetcher(inner, limiter, clock)({ url: 'https://t.example.com/' });
    expect(limiter.pausedUntil('t.example.com')).toBe(1_000_000 + 3_600_000);
  });

  it('backs off exponentially on repeated 5xx and resets on success', () => {
    const limiter = new HostLimiter(undefined, fixedClock(0));
    expect(limiter.backoff('h.example.com')).toBe(30_000);
    expect(limiter.backoff('h.example.com')).toBe(60_000);
    expect(limiter.backoff('h.example.com')).toBe(120_000);
    limiter.succeeded('h.example.com');
    expect(limiter.backoff('h.example.com')).toBe(30_000);
  });

  it('waits out a pause before the next request starts', async () => {
    const limiter = new HostLimiter({ maxConcurrent: 1, minIntervalMs: 0 });
    limiter.backoff('p.example.com', 80);
    const t0 = performance.now();
    await limiter.run('p.example.com', () => Promise.resolve());
    expect(performance.now() - t0).toBeGreaterThanOrEqual(75);
  });
});
