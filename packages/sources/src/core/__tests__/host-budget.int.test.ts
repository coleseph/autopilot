/**
 * T-714 AC 1 against a real Valkey (VALKEY_URL; CI runs a service container). Three workers, each
 * with its own in-process limiter and its own connection, share one per-host budget. The counting
 * fetcher stands in for the fixture host and records when each request reaches it.
 */
import { randomBytes } from 'node:crypto';
import { CRAWL_KEY_PREFIX, STORED_CRAWL_KEY_RE, createValkeyKv } from '@autopilot/kv';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Fetcher } from '../fetcher.js';
import {
  HostBudgetUnavailable,
  SharedHostLimiter,
  sharedPoliteFetcher,
  type HostBudget,
} from '../host-budget.js';
import { HostLimiter } from '../politeness.js';

const URL_ = process.env['VALKEY_URL'];
const SECRET = randomBytes(32);
const BUDGET: HostBudget = { windowMs: 1_000, perWindow: 2, perHour: 6_000 };

describe.skipIf(URL_ === undefined)('T-714 shared host budget on Valkey', () => {
  const url = URL_ ?? '';
  const closers: (() => Promise<void>)[] = [];
  let raw: Redis;

  const worker = (): SharedHostLimiter => {
    const s = createValkeyKv({ url, keySecret: SECRET, keyPrefix: CRAWL_KEY_PREFIX });
    closers.push(s.close);
    return new SharedHostLimiter(new HostLimiter({ maxConcurrent: 2, minIntervalMs: 0 }), {
      store: s.kv,
      budgetFor: () => BUDGET,
    });
  };

  beforeAll(async () => {
    raw = new Redis(url);
    await raw.flushdb();
  });
  afterAll(async () => {
    for (const c of closers) await c();
    raw.disconnect();
  });

  it('AC 1: three workers never exceed 2 starts per wall-clock second on one host', async () => {
    const host = 'counting.fixture.test';
    const workers = [worker(), worker(), worker()];
    const arrivals: number[] = [];
    const counting: Fetcher = (req) => {
      arrivals.push(Date.now());
      return Promise.resolve({
        status: 200,
        url: req.url,
        notModified: false,
        headers: {},
        body: Buffer.from('{}'),
        redirects: [],
      });
    };
    const fetchers = workers.map((w) => sharedPoliteFetcher(counting, w));
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        (fetchers[i % 3] as Fetcher)({ url: `https://${host}/jobs/${String(i)}` }),
      ),
    );
    expect(arrivals).toHaveLength(12);
    const perSecond = new Map<number, number>();
    for (const t of arrivals) {
      const s = Math.floor(t / 1_000);
      perSecond.set(s, (perSecond.get(s) ?? 0) + 1);
    }
    expect(Math.max(...perSecond.values())).toBeLessThanOrEqual(2);
    // The hourly counter saw every start, and every stored key is a hashed crawl key.
    const keys = await raw.keys('*');
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.every((k) => STORED_CRAWL_KEY_RE.test(k))).toBe(true);
    expect(keys.join(' ')).not.toContain('fixture');
  }, 20_000);

  it('AC 1: a 429 seen by one worker pauses the host for the others', async () => {
    const host = 'throttled.fixture.test';
    const [a, b] = [worker(), worker()];
    let calls = 0;
    const throttled: Fetcher = (req) => {
      calls += 1;
      return Promise.resolve({
        status: calls === 1 ? 429 : 200,
        url: req.url,
        notModified: false,
        headers: calls === 1 ? { 'retry-after': '2' } : {},
        body: Buffer.alloc(0),
        redirects: [],
      });
    };
    await sharedPoliteFetcher(throttled, a)({ url: `https://${host}/a` });
    const t0 = Date.now();
    await sharedPoliteFetcher(throttled, b)({ url: `https://${host}/b` });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(1_500);
  }, 10_000);

  it('fails closed when the store is unreachable: nothing is fetched', async () => {
    const dead = createValkeyKv({
      url: 'redis://127.0.0.1:1/0',
      keySecret: SECRET,
      keyPrefix: CRAWL_KEY_PREFIX,
    });
    closers.push(dead.close);
    const limiter = new SharedHostLimiter(new HostLimiter(), {
      store: dead.kv,
      budgetFor: () => BUDGET,
    });
    let fetched = 0;
    await expect(
      limiter.run('down.fixture.test', () => {
        fetched += 1;
        return Promise.resolve();
      }),
    ).rejects.toBeInstanceOf(HostBudgetUnavailable);
    expect(fetched).toBe(0);
  });
});
