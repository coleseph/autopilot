/** T-712 AC 3: typed retries, Retry-After, the overload breaker and the concurrency limit. */
import { describe, expect, it as vitestIt } from 'vitest';
import { allowAllConsent } from '../testing.js';
import { LlmGatewayError } from '../errors.js';
import { createGateway } from '../gateway.js';
import { createMemoryLedger } from '../ledger.js';
import {
  DEFAULT_RETRY,
  classifyHttpStatus,
  createBreaker,
  createLimiter,
  retryAfterMs,
  retryDelay,
} from '../resilience.js';
import { fakeTransport, publicRoute, reply, USER_A } from './support.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const job = { description: 'Must be authorized to work in the US.' };
const ok = reply({ knockouts: [] });

function harness(fail: (n: number) => LlmGatewayError | null) {
  const ledger = createMemoryLedger();
  const waits: number[] = [];
  let n = 0;
  const transport = fakeTransport(() => {
    n += 1;
    const err = fail(n);
    return err === null ? ok : Promise.reject(err);
  });
  let clock = 0;
  const breaker = createBreaker({ threshold: 5, openMs: 30_000 }, () => clock);
  const gateway = createGateway({
    consent: allowAllConsent(),
    transport,
    ledger,
    breaker,
    random: () => 0.5,
    sleep: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
  });
  const run = () => gateway.run(publicRoute, { userId: USER_A }, job);
  return {
    ledger,
    waits,
    transport,
    breaker,
    run,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

const err = (code: 'permanent' | 'rate_limited' | 'overloaded' | 'transient', after?: number) =>
  new LlmGatewayError(code, code, 'extractKnockouts', { retryAfterMs: after });

describe('error classes', () => {
  it('maps statuses', () => {
    expect(classifyHttpStatus(undefined)).toBe('transient');
    expect(classifyHttpStatus(400)).toBe('permanent');
    expect(classifyHttpStatus(429)).toBe('rate_limited');
    expect(classifyHttpStatus(529)).toBe('overloaded');
    expect(classifyHttpStatus(502)).toBe('transient');
  });

  it('reads Retry-After in ms, seconds or as a date', () => {
    const h = (m: Record<string, string>) => (n: string) => m[n];
    expect(retryAfterMs(h({ 'retry-after-ms': '250' }))).toBe(250);
    expect(retryAfterMs(h({ 'retry-after': '3' }))).toBe(3_000);
    expect(retryAfterMs(h({ 'retry-after': new Date(10_000).toUTCString() }), 4_000)).toBe(6_000);
    expect(retryAfterMs(h({}))).toBeUndefined();
  });

  it('backs off exponentially with jitter, capped, and stops after maxAttempts', () => {
    const e = err('transient');
    expect(retryDelay(DEFAULT_RETRY, e, 1, () => 0.999)).toBe(999);
    expect(retryDelay(DEFAULT_RETRY, e, 2, () => 0.999)).toBe(1_998);
    expect(retryDelay(DEFAULT_RETRY, e, 3)).toBeNull();
    expect(retryDelay(DEFAULT_RETRY, err('permanent'), 1)).toBeNull();
    expect(retryDelay(DEFAULT_RETRY, err('rate_limited', 120_000), 1)).toBeNull();
  });
});

describe('gateway retries', () => {
  it('never retries a 400', async () => {
    const h = harness(() => err('permanent'));
    await expect(h.run()).rejects.toMatchObject({ code: 'permanent', retryable: false });
    expect(h.transport.requests).toHaveLength(1);
    expect(h.waits).toEqual([]);
    expect(h.ledger.rows.map((r) => r.outcome)).toEqual(['permanent']);
  });

  it('retries a 429 after its Retry-After, then succeeds', async () => {
    const h = harness((n) => (n === 1 ? err('rate_limited', 4_000) : null));
    await expect(h.run()).resolves.toMatchObject({ cacheHit: false });
    expect(h.waits).toEqual([4_000]);
    expect(h.ledger.rows.map((r) => r.outcome)).toEqual(['ok']);
  });

  it('gives up after three attempts with one ledger row', async () => {
    const h = harness(() => err('transient'));
    await expect(h.run()).rejects.toMatchObject({ code: 'transient' });
    expect(h.transport.requests).toHaveLength(3);
    expect(h.waits).toEqual([500, 1_000]);
    expect(h.ledger.rows.map((r) => r.outcome)).toEqual(['transient']);
  });
});

describe('overload breaker', () => {
  it('five consecutive 529s open it; then calls fail fast without reaching the provider', async () => {
    const h = harness(() => err('overloaded'));
    // Two calls of three attempts each: the fifth overloaded reply opens the breaker mid-call.
    await expect(h.run()).rejects.toMatchObject({ code: 'overloaded' });
    await expect(h.run()).rejects.toMatchObject({ code: 'budget_unavailable' });
    expect(h.transport.requests).toHaveLength(5);
    expect(h.breaker.state()).toBe('open');
    await expect(h.run()).rejects.toMatchObject({ code: 'budget_unavailable', retryable: true });
    expect(h.transport.requests).toHaveLength(5);
    expect(h.ledger.rows.at(-1)?.outcome).toBe('circuit_open');
  });

  it('lets one probe through after the open period; success closes it', async () => {
    const h = harness((n) => (n <= 5 ? err('overloaded') : null));
    await h.run().catch(() => undefined);
    await h.run().catch(() => undefined);
    expect(h.breaker.state()).toBe('open');
    h.advance(30_000);
    expect(h.breaker.state()).toBe('half_open');
    await expect(h.run()).resolves.toMatchObject({ cacheHit: false });
    expect(h.breaker.state()).toBe('closed');
  });

  it('a failed probe re-opens it, and only one probe runs at a time', () => {
    let clock = 0;
    const b = createBreaker({ threshold: 2, openMs: 1_000 }, () => clock);
    b.record('overloaded');
    b.record('overloaded');
    expect(b.tryAcquire()).toBe(false);
    clock = 1_000;
    expect(b.tryAcquire()).toBe(true);
    expect(b.tryAcquire()).toBe(false);
    b.record('overloaded');
    expect(b.state()).toBe('open');
  });

  it('a non-overload error breaks the streak', () => {
    const b = createBreaker({ threshold: 2, openMs: 1_000 }, () => 0);
    b.record('overloaded');
    b.record('other');
    b.record('overloaded');
    expect(b.state()).toBe('closed');
  });
});

describe('concurrency limit', () => {
  it('runs at most maxConcurrent at once and queues the rest', async () => {
    const limiter = createLimiter({ maxConcurrent: 2, maxQueueMs: 1_000 });
    let peak = 0;
    const gates: (() => void)[] = [];
    const task = () =>
      limiter.run(async () => {
        peak = Math.max(peak, limiter.inFlight());
        await new Promise<void>((r) => gates.push(r));
      }, 'r');
    const all = Promise.all([task(), task(), task(), task()]);
    await Promise.resolve();
    expect(limiter.inFlight()).toBe(2);
    while (gates.length > 0 || limiter.inFlight() > 0) {
      gates.shift()?.();
      await new Promise<void>((r) => setImmediate(r));
    }
    await all;
    expect(peak).toBe(2);
  });

  it('fails as transient when no slot frees in time', async () => {
    const limiter = createLimiter({ maxConcurrent: 1, maxQueueMs: 10 });
    let release!: () => void;
    const held = limiter.run(() => new Promise<void>((r) => (release = r)), 'r');
    await expect(limiter.run(() => Promise.resolve(1), 'r')).rejects.toMatchObject({
      code: 'transient',
    });
    release();
    await held;
  });
});
