/**
 * T-823 (F-49): waiting for a host's budget is not failing. A wait that would outlast the refresh's
 * deadline gives the board back with the time the host opens again, and an abandoned refresh leaves
 * the limiter's line without spending anything.
 */
import { CRAWL_KEY_PREFIX, MemoryKv, hashKeys } from '@autopilot/kv';
import { describe, expect, it } from 'vitest';
import { discoveryClient } from '../connector.js';
import type { Fetcher, FetchResult } from '../fetcher.js';
import {
  HostBudgetExhausted,
  SharedHostLimiter,
  sharedPoliteFetcher,
  type HostBudget,
  type HostBudgetStore,
} from '../host-budget.js';
import { HostLimiter, type Clock } from '../politeness.js';
import { RobotsCache } from '../robots.js';

const HOST = 'boards-api.greenhouse.io';
const URL_ = `https://${HOST}/v1/boards/acme/jobs`;
const START = 1_000_000_000_000;
const MIN = 60_000;

/** A virtual clock: `advance` wakes sleepers in time order up to the new time. */
function virtualClock() {
  let t = START;
  const sleepers: { at: number; wake: () => void }[] = [];
  const clock: Clock = {
    now: () => t,
    sleep: (ms) =>
      new Promise<void>((wake) => {
        sleepers.push({ at: t + Math.max(0, ms), wake });
      }),
  };
  const settle = async () => {
    for (let i = 0; i < 20; i += 1) await new Promise<void>((r) => setImmediate(r));
  };
  const advance = async (ms: number): Promise<void> => {
    const end = t + ms;
    await settle();
    for (;;) {
      sleepers.sort((a, b) => a.at - b.at);
      const next = sleepers[0];
      if (next === undefined || next.at > end) break;
      sleepers.shift();
      t = next.at;
      next.wake();
      await settle();
    }
    t = end;
    await settle();
  };
  return { clock, advance, settle, sleeping: () => sleepers.length };
}

/** Counts every write to the shared budget, so a test can show that nothing was spent. */
function countingStore(clock: Clock): HostBudgetStore & { readonly hits: string[] } {
  const inner = hashKeys(new MemoryKv(() => clock.now()), 'c'.repeat(32), CRAWL_KEY_PREFIX);
  const hits: string[] = [];
  return {
    hits,
    hit: (key, windowMs) => {
      hits.push(key);
      return inner.hit(key, windowMs);
    },
    get: (key) => inner.get(key),
    set: (key, value, ttl) => inner.set(key, value, ttl),
  };
}

const ok: FetchResult = {
  status: 200,
  url: URL_,
  notModified: false,
  headers: {},
  body: Buffer.alloc(0),
  redirects: [],
};

function rig(budget: HostBudget = { windowMs: 1_000, perWindow: 2, perHour: 6_000 }) {
  const v = virtualClock();
  const store = countingStore(v.clock);
  const local = new HostLimiter({ maxConcurrent: 2, minIntervalMs: 0 }, v.clock);
  const shared = new SharedHostLimiter(local, {
    store,
    budgetFor: () => budget,
    clock: v.clock,
    jitterMs: () => 0,
  });
  const sent: string[] = [];
  const inner: Fetcher = (req) => {
    sent.push(req.url);
    return Promise.resolve(ok);
  };
  return { ...v, store, shared, sent, fetcher: sharedPoliteFetcher(inner, shared, v.clock) };
}

const outcome = (p: Promise<unknown>) =>
  p.then(
    () => 'sent' as const,
    (err: unknown) => err,
  );

describe('T-823 AC 2: a host pause of 1 to 5 minutes is waiting, not failing', () => {
  it.each([2, 3, 5])(
    'a %i minute pause gives the board back with the time the pause ends (90 s deadline)',
    async (minutes) => {
      const r = rig();
      await r.shared.backoff(HOST, minutes * MIN);
      const deadlineAtMs = START + 90_000;
      const got = await outcome(r.fetcher({ url: URL_, deadlineAtMs }));
      expect(got).toBeInstanceOf(HostBudgetExhausted);
      expect(got).toMatchObject({ reason: 'paused', retryAtMs: START + minutes * MIN });
      // Decided at once: nobody sleeps through the deadline, and nothing was sent or spent.
      expect(r.clock.now()).toBe(START);
      expect(r.sent).toEqual([]);
      expect(r.store.hits).toEqual([]);
    },
  );

  it('waits out a 1 minute pause, which ends before a 90 s deadline, and then asks', async () => {
    const r = rig();
    await r.shared.backoff(HOST, MIN);
    const p = outcome(r.fetcher({ url: URL_, deadlineAtMs: START + 90_000 }));
    await r.advance(59_000);
    expect(r.sent).toEqual([]);
    await r.advance(2_000);
    expect(await p).toBe('sent');
  });

  it('a 1 minute pause gives the board back when under a minute is left', async () => {
    const r = rig();
    await r.shared.backoff(HOST, MIN);
    const got = await outcome(r.fetcher({ url: URL_, deadlineAtMs: START + 45_000 }));
    expect(got).toMatchObject({ reason: 'paused', retryAtMs: START + MIN });
    expect(r.sent).toEqual([]);
  });

  it('still waits out a pause that ends before the deadline', async () => {
    const r = rig();
    await r.shared.backoff(HOST, 30_000);
    const p = outcome(r.fetcher({ url: URL_, deadlineAtMs: START + 90_000 }));
    await r.advance(29_000);
    expect(r.sent).toEqual([]);
    await r.advance(2_000);
    expect(await p).toBe('sent');
  });

  it('a rate window that opens after the deadline gives the board back too', async () => {
    // A robots.txt Crawl-delay of ten minutes: one start per window.
    const r = rig({ windowMs: 10 * MIN, perWindow: 1, perHour: 6 });
    expect(await outcome(r.fetcher({ url: URL_ }))).toBe('sent');
    const got = await outcome(r.fetcher({ url: URL_, deadlineAtMs: r.clock.now() + 90_000 }));
    expect(got).toBeInstanceOf(HostBudgetExhausted);
    const windowEnd = (Math.floor(START / (10 * MIN)) + 1) * 10 * MIN;
    expect(got).toMatchObject({ reason: 'paused', retryAtMs: windowEnd });
    expect(r.sent).toHaveLength(1);
  });
});

describe('T-823 AC 3: an aborted refresh leaves the line', () => {
  it('makes no request and spends no budget when it is aborted during a pause', async () => {
    const r = rig();
    await r.shared.backoff(HOST, 60_000);
    const stop = new AbortController();
    const p = outcome(r.fetcher({ url: URL_ }, stop.signal));
    await r.advance(10_000);
    stop.abort(new Error('board deadline'));
    const got = await p;
    expect(got).toBeInstanceOf(HostBudgetExhausted);
    expect(got).toMatchObject({ reason: 'waiting' });
    await r.advance(10 * MIN);
    expect(r.sent).toEqual([]);
    expect(r.store.hits).toEqual([]);
  });

  it('gives its place to the next caller when it is aborted in the queue', async () => {
    const r = rig();
    // Two long requests hold both local slots of the host.
    const gates: (() => void)[] = [];
    const slow: Fetcher = () =>
      new Promise<FetchResult>((resolve) => {
        gates.push(() => {
          resolve(ok);
        });
      });
    const busy = sharedPoliteFetcher(slow, r.shared, r.clock);
    const first = busy({ url: URL_ });
    const second = busy({ url: URL_ });
    await r.settle();
    expect(gates).toHaveLength(2);

    const stop = new AbortController();
    const abandoned = outcome(r.fetcher({ url: URL_ }, stop.signal));
    const next = outcome(r.fetcher({ url: `${URL_}?next` }));
    await r.settle();
    const spentBefore = r.store.hits.length;
    stop.abort(new Error('board deadline'));
    expect(await abandoned).toMatchObject({ reason: 'waiting' });

    gates[0]?.();
    await first;
    await r.advance(2_000);
    expect(await next).toBe('sent');
    // The abandoned caller never reached the budget or the wire; only `next` did: one try at
    // the full window, one at the next window, and its hourly count.
    expect(r.sent).toEqual([`${URL_}?next`]);
    expect(r.store.hits.length - spentBefore).toBe(3);
    gates[1]?.();
    await second;
  });

  it('holds no rate slot when it is aborted while the window is full', async () => {
    const r = rig({ windowMs: 2_000, perWindow: 1, perHour: 600 });
    expect(await outcome(r.fetcher({ url: URL_ }))).toBe('sent');
    const stop = new AbortController();
    const abandoned = outcome(r.fetcher({ url: URL_ }, stop.signal));
    await r.settle();
    stop.abort(new Error('lease lost'));
    expect(await abandoned).toMatchObject({ reason: 'waiting' });
    // The next window's only slot is free for someone else, and the hour counts one start so far.
    await r.advance(2_000);
    expect(await outcome(r.fetcher({ url: `${URL_}?next` }))).toBe('sent');
    expect(r.sent).toEqual([URL_, `${URL_}?next`]);
  });
});

describe('T-823 AC 3: the robots.txt request of a crawl follows the same rules', () => {
  const PAGE = `https://${HOST}/jobs/1`;

  it('leaves at the deadline during a pause: nothing sent, nothing spent', async () => {
    const r = rig();
    const robots = new RobotsCache(r.fetcher, 'AutopilotBot', r.clock);
    const client = discoveryClient(r.fetcher, 'crawl', robots, START + 90_000);
    await r.shared.backoff(HOST, 4 * MIN);
    const got = await outcome(client.fetch({ url: PAGE }));
    expect(got).toMatchObject({ reason: 'paused', retryAtMs: START + 4 * MIN });
    expect(r.clock.now()).toBe(START);
    expect(r.sent).toEqual([]);
    expect(r.store.hits).toEqual([]);
  });

  it('leaves when the refresh is aborted while robots.txt waits for the host', async () => {
    const r = rig();
    const robots = new RobotsCache(r.fetcher, 'AutopilotBot', r.clock);
    const client = discoveryClient(r.fetcher, 'crawl', robots);
    await r.shared.backoff(HOST, 4 * MIN);
    const stop = new AbortController();
    const p = outcome(client.fetch({ url: PAGE }, stop.signal));
    await r.advance(90_000);
    stop.abort(new Error('board deadline'));
    expect(await p).toMatchObject({ reason: 'waiting' });
    await r.advance(4 * MIN);
    expect(r.sent).toEqual([]);
    expect(r.store.hits).toEqual([]);
  });

  it('does not remember an aborted robots.txt request as a refusal', async () => {
    const v = virtualClock();
    let hang = true;
    const sent: string[] = [];
    const inner: Fetcher = (req, signal) => {
      sent.push(req.url);
      if (!hang) return Promise.resolve({ ...ok, status: 404 });
      return new Promise((_, reject) => {
        signal?.addEventListener(
          'abort',
          () => {
            reject(new Error('aborted'));
          },
          { once: true },
        );
      });
    };
    const robots = new RobotsCache(inner, 'AutopilotBot', v.clock);
    const client = discoveryClient(inner, 'crawl', robots);
    const stop = new AbortController();
    const p = outcome(client.fetch({ url: PAGE }, stop.signal));
    await v.settle();
    stop.abort(new Error('board deadline'));
    expect(await p).toBeInstanceOf(Error);
    hang = false;
    // The next refresh asks robots.txt again and is allowed: the host was never marked as closed.
    expect(await outcome(client.fetch({ url: PAGE }))).toBe('sent');
    expect(sent).toEqual([`https://${HOST}/robots.txt`, `https://${HOST}/robots.txt`, PAGE]);
  });
});
