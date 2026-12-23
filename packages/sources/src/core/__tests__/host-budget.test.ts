/** Shared per-host budget across workers (T-714 §2, AB-04). Virtual time; the store is MemoryKv. */
import { CRAWL_KEY_PREFIX, MemoryKv, hashKeys } from '@autopilot/kv';
import { describe, expect, it } from 'vitest';
import { ConnectorRegistry, type BoardRef } from '../connector.js';
import type { Fetcher } from '../fetcher.js';
import {
  HOUR_MS,
  HostBudgetExhausted,
  HostBudgetUnavailable,
  SharedHostLimiter,
  sharedPoliteFetcher,
  type HostBudget,
  type HostBudgetStore,
} from '../host-budget.js';
import { HostLimiter, type Clock } from '../politeness.js';
import { RobotsCache } from '../robots.js';
import {
  runDiscoveryTick,
  type BoardOutcome,
  type BoardStore,
  type JobSink,
} from '../scheduler.js';
import { fixtureConnector } from './fixture-connector.js';

const HOST = 'boards-api.greenhouse.io';
const ATS: HostBudget = { windowMs: 1_000, perWindow: 2, perHour: 6_000 };
const SECRET = 'c'.repeat(32);

/** A virtual clock: sleepers wake in time order; `drain` runs until nobody is left sleeping. */
function virtualClock(start = 1_000_000_000_000) {
  let t = start;
  const sleepers: { at: number; wake: () => void }[] = [];
  const clock: Clock = {
    now: () => t,
    sleep: (ms) =>
      new Promise<void>((wake) => {
        sleepers.push({ at: t + Math.max(0, ms), wake });
      }),
  };
  const tick = () =>
    new Promise<void>((r) => {
      setImmediate(r);
    });
  async function drain(until: Promise<unknown>): Promise<void> {
    const state = { done: false };
    const mark = () => {
      state.done = true;
    };
    until.then(mark, mark);
    for (let guard = 0; guard < 100_000; guard += 1) {
      if (state.done) break;
      await tick();
      if (sleepers.length === 0) continue;
      sleepers.sort((a, b) => a.at - b.at);
      const next = sleepers.shift();
      if (next === undefined) continue;
      t = Math.max(t, next.at);
      next.wake();
    }
  }
  return { clock, drain };
}

function sharedStore(clock: Clock): HostBudgetStore {
  return hashKeys(new MemoryKv(() => clock.now()), SECRET, CRAWL_KEY_PREFIX);
}

function worker(store: HostBudgetStore, clock: Clock, budget: HostBudget = ATS) {
  const local = new HostLimiter({ maxConcurrent: 2, minIntervalMs: 0 }, clock);
  return new SharedHostLimiter(local, {
    store,
    budgetFor: () => budget,
    clock,
    jitterMs: () => 0,
  });
}

describe('SharedHostLimiter (T-714 AC 1)', () => {
  it('three workers together never start more than the per-window rate on one host', async () => {
    const { clock, drain } = virtualClock();
    const store = sharedStore(clock);
    const workers = [worker(store, clock), worker(store, clock), worker(store, clock)];
    const starts: number[] = [];
    const all = Promise.all(
      Array.from({ length: 60 }, (_, i) =>
        (workers[i % 3] as SharedHostLimiter).run(HOST, () => {
          starts.push(clock.now());
          return Promise.resolve();
        }),
      ),
    );
    await drain(all);
    await all;
    expect(starts).toHaveLength(60);
    const perWindow = new Map<number, number>();
    for (const s of starts) {
      const w = Math.floor(s / ATS.windowMs);
      perWindow.set(w, (perWindow.get(w) ?? 0) + 1);
    }
    expect(Math.max(...perWindow.values())).toBeLessThanOrEqual(ATS.perWindow);
    // 60 starts at 2 a second take at least 29 whole seconds.
    expect((starts.at(-1) ?? 0) - (starts[0] ?? 0)).toBeGreaterThanOrEqual(29_000);
  });

  it('a per-company host gets one start per 2 seconds across workers', async () => {
    const { clock, drain } = virtualClock();
    const store = sharedStore(clock);
    const company: HostBudget = { windowMs: 2_000, perWindow: 1, perHour: 600 };
    const workers = [worker(store, clock, company), worker(store, clock, company)];
    const starts: number[] = [];
    const all = Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        (workers[i % 2] as SharedHostLimiter).run('acme.recruitee.com', () => {
          starts.push(clock.now());
          return Promise.resolve();
        }),
      ),
    );
    await drain(all);
    await all;
    const windows = starts.map((s) => Math.floor(s / 2_000));
    expect(new Set(windows).size).toBe(10);
  });

  it('reports hourly use after each admitted start, for the budget-used metric', async () => {
    const { clock, drain } = virtualClock();
    const seen: [string, number, number][] = [];
    const limiter = new SharedHostLimiter(new HostLimiter(undefined, clock), {
      store: sharedStore(clock),
      budgetFor: () => ATS,
      clock,
      jitterMs: () => 0,
      onAdmit: (host, used, cap) => seen.push([host, used, cap]),
    });
    for (let i = 0; i < 2; i += 1) {
      const p = limiter.admit(HOST);
      await drain(p);
      await p;
    }
    expect(seen).toEqual([
      [HOST, 1, 6_000],
      [HOST, 2, 6_000],
    ]);
  });

  it('over the hourly cap a start is deferred to the next hour, not failed', async () => {
    const { clock, drain } = virtualClock();
    const store = sharedStore(clock);
    const capped = worker(store, clock, { windowMs: 1_000, perWindow: 10, perHour: 3 });
    const other = worker(store, clock, { windowMs: 1_000, perWindow: 10, perHour: 3 });
    for (const w of [capped, other, capped]) {
      const p = w.admit(HOST);
      await drain(p);
      await p;
    }
    const hour = Math.floor(clock.now() / HOUR_MS);
    const refused = other.admit(HOST);
    await expect(refused).rejects.toBeInstanceOf(HostBudgetExhausted);
    await expect(refused).rejects.toMatchObject({
      reason: 'hourly_cap',
      retryAtMs: (hour + 1) * HOUR_MS,
    });
  });

  it('a 429 on one worker pauses the host for every worker until Retry-After', async () => {
    const { clock, drain } = virtualClock();
    const store = sharedStore(clock);
    const a = worker(store, clock);
    const b = worker(store, clock);
    const t0 = clock.now();
    await a.backoff(HOST, 10_000);
    let startedAt = 0;
    const p = b.run(HOST, () => {
      startedAt = clock.now();
      return Promise.resolve();
    });
    await drain(p);
    await p;
    expect(startedAt).toBeGreaterThanOrEqual(t0 + 10_000);
  });

  it('a pause longer than the wait limit defers the board instead of holding the worker', async () => {
    const { clock } = virtualClock();
    const store = sharedStore(clock);
    await worker(store, clock).backoff(HOST, 3_600_000);
    await expect(worker(store, clock).admit(HOST)).rejects.toMatchObject({
      name: 'HostBudgetExhausted',
      reason: 'paused',
    });
  });

  it('Retry-After wins over the local backoff, and a shorter pause never shortens a longer one', async () => {
    const { clock } = virtualClock();
    const store = sharedStore(clock);
    const a = worker(store, clock);
    expect(await a.backoff(HOST, 7_200_000)).toBe(7_200_000);
    await a.backoff(HOST, 5_000);
    const raw = await store.get(`pause:${HOST}`);
    expect(Number(raw)).toBe(clock.now() + 7_200_000);
  });

  it('fails closed: a store error refuses the start, fetches nothing and reports once', async () => {
    const { clock } = virtualClock();
    const down: HostBudgetStore = {
      hit: () => Promise.reject(new Error('ECONNREFUSED')),
      get: () => Promise.reject(new Error('ECONNREFUSED')),
      set: () => Promise.reject(new Error('ECONNREFUSED')),
    };
    let reports = 0;
    const limiter = new SharedHostLimiter(new HostLimiter(undefined, clock), {
      store: down,
      budgetFor: () => ATS,
      clock,
      onUnavailable: () => {
        reports += 1;
      },
    });
    let fetched = 0;
    await expect(
      limiter.run(HOST, () => {
        fetched += 1;
        return Promise.resolve();
      }),
    ).rejects.toBeInstanceOf(HostBudgetUnavailable);
    expect(fetched).toBe(0);
    expect(reports).toBe(1);
    await expect(limiter.ready()).rejects.toBeInstanceOf(HostBudgetUnavailable);
  });

  it('the shared fetcher pauses every worker on a 429 with Retry-After', async () => {
    const { clock } = virtualClock();
    const store = sharedStore(clock);
    const throttled: Fetcher = () =>
      Promise.resolve({
        status: 429,
        url: `https://${HOST}/v1/boards/acme/jobs`,
        notModified: false,
        headers: { 'retry-after': '120' },
        body: Buffer.alloc(0),
        redirects: [],
      });
    const f = sharedPoliteFetcher(throttled, worker(store, clock), clock);
    await f({ url: `https://${HOST}/v1/boards/acme/jobs` });
    expect(Number(await store.get(`pause:${HOST}`))).toBe(clock.now() + 120_000);
  });
});

describe('robots.txt under the shared budget (T-714)', () => {
  it('a budget refusal is not cached as disallow-all: the next call fetches robots again', async () => {
    let calls = 0;
    const fetcher: Fetcher = (req) => {
      calls += 1;
      if (calls === 1) return Promise.reject(new HostBudgetExhausted('hourly_cap', 0));
      return Promise.resolve({
        status: 200,
        url: req.url,
        notModified: false,
        headers: { 'content-type': 'text/plain' },
        body: Buffer.from('User-agent: *\nAllow: /\n'),
        redirects: [],
      });
    };
    const robots = new RobotsCache(fetcher, 'AutopilotBot');
    const url = new URL('https://careers.fixture-co.test/jobs');
    await expect(robots.isAllowed(url)).rejects.toBeInstanceOf(HostBudgetExhausted);
    expect(await robots.isAllowed(url)).toBe(true);
    expect(calls).toBe(2);
  });
});

describe('discovery tick with the shared budget (T-714)', () => {
  const board: BoardRef = {
    id: '00000000-0000-4000-8000-000000000001',
    ats: 'fixture',
    slug: 'acme',
    url: null,
    etag: null,
  };
  function store(): BoardStore & { claimed: number; recorded: BoardOutcome[] } {
    const s = {
      claimed: 0,
      recorded: [] as BoardOutcome[],
      claimDue: () => {
        s.claimed += 1;
        return Promise.resolve([board]);
      },
      record: (_b: BoardRef, o: BoardOutcome) => {
        s.recorded.push(o);
        return Promise.resolve();
      },
    };
    return s;
  }
  const sink: JobSink = { upsert: () => Promise.resolve() };
  const registry = new ConnectorRegistry([fixtureConnector()]);

  it('the store down: the tick claims nothing and reports the budget unavailable', async () => {
    const s = store();
    const fetcher: Fetcher = () => Promise.reject(new Error('not reached'));
    const summary = await runDiscoveryTick({
      store: s,
      registry,
      sink,
      fetcher,
      robots: new RobotsCache(fetcher, 'AutopilotBot'),
      shared: { ready: () => Promise.reject(new HostBudgetUnavailable()) },
    });
    expect(summary).toMatchObject({ boards: 0, budgetUnavailable: true });
    expect(s.claimed).toBe(0);
  });

  it('a budget refusal defers the board: not recorded, so health and failures are untouched', async () => {
    const s = store();
    const fetcher: Fetcher = () => Promise.reject(new HostBudgetExhausted('hourly_cap', 0));
    const summary = await runDiscoveryTick({
      store: s,
      registry,
      sink,
      fetcher,
      robots: new RobotsCache(fetcher, 'AutopilotBot'),
      shared: { ready: () => Promise.resolve() },
    });
    expect(summary).toMatchObject({ boards: 1, deferred: 1, failed: 0, budgetUnavailable: false });
    expect(s.recorded).toEqual([]);
  });
});
