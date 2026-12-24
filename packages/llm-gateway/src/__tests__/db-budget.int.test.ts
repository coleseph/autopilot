/**
 * T-712 part 2 over Postgres: two gateways with their own connection pools stand in for two
 * processes. They share one atomic budget (AC 1, AC 2) and one shared response cache (AC 2),
 * and the shared cache holds only all-S0 route output (AC 4).
 */
import { allowAllConsent } from '../testing.js';
import { type DataAccessHandle } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { createMemoryBudget } from '../budget.js';
import { createDbBudget, createDbSharedCache } from '../db-budget.js';
import { createMemoryCache } from '../cache.js';
import type { LlmGatewayError } from '../errors.js';
import { createGateway, type Gateway } from '../gateway.js';
import { createLimiter } from '../resilience.js';
import { createMemoryLedger } from '../ledger.js';
import { fakeTransport, publicRoute, reply, userRoute, USER_A } from './support.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const ok = reply({ knockouts: ['US work authorization'] });

describe.skipIf(DATABASE_URL === undefined)('T-712 database budgets and shared cache', () => {
  let tdb: TestDatabase;
  let p1: DataAccessHandle;
  let p2: DataAccessHandle;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(DATABASE_URL ?? '');
    url.pathname = `/${tdb.name}`;
    p1 = await loginDataAccess(tdb, 'worker', { max: 6 });
    p2 = await loginDataAccess(tdb, 'worker', { max: 6 });
    await tdb.pool.query(
      "INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'wos_a', 'a@x.test')",
      [USER_A],
    );
  });
  afterAll(async () => {
    await p1.close();
    await p2.close();
    await tdb.drop();
  });

  async function worstFor(description: string): Promise<number> {
    let worst = 0;
    const store = createMemoryBudget({ userSpent: () => Promise.resolve(0) });
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: fakeTransport(() => ok),
      ledger: createMemoryLedger(),
      budget: {
        reserve(req) {
          worst = req.worstMicros;
          return store.reserve(req);
        },
        settle: (h, n) => store.settle(h, n),
        release: (h) => store.release(h),
      },
    });
    await gateway.run(publicRoute, { userId: null }, { description });
    return worst;
  }

  it('admits at most the calls that fit when 50 run at once across two processes (AC 1, 2)', async () => {
    const worst = await worstFor('job 00');
    let open: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      open = r;
    });
    const transport = fakeTransport(async () => {
      await gate;
      return ok;
    });
    const limits = {
      userDailyMicros: 1e6,
      routeDailyMicros: { extractKnockouts: worst * 10 + worst - 1 },
      defaultRouteDailyMicros: 1e6,
    };
    const make = (data: DataAccessHandle): Gateway =>
      createGateway({
        consent: allowAllConsent(),
        transport,
        ledger: createMemoryLedger(),
        budget: createDbBudget(data),
        limits,
        // The hold is taken before the per-process concurrency limit (8 by default). The race
        // decides which process wins the 10 holds; when more than 8 land on one, the rest wait in
        // its limiter, never reach the transport, and the count below never reaches 50. Room for
        // every call keeps this test about the budget alone.
        limiter: createLimiter({ maxConcurrent: 50, maxQueueMs: 30_000 }),
      });
    const [g1, g2] = [make(p1), make(p2)];
    let refusedSoFar = 0;
    const calls = Array.from({ length: 50 }, (_, i) =>
      (i % 2 === 0 ? g1 : g2)
        .run(publicRoute, { userId: null }, { description: `job ${String(i).padStart(2, '0')}` })
        .catch((e: unknown) => {
          refusedSoFar++;
          throw e;
        }),
    );
    const settled = Promise.allSettled(calls);
    // Open the gate only once every call has either taken a hold (and is waiting in the transport)
    // or been refused. A fixed sleep was not enough on a slow runner: calls still reserving when the
    // first holds settled for less than their worst case were then admitted against freed budget,
    // which is correct behaviour but breaks the count this test asserts (T-712).
    const deadline = Date.now() + 20_000;
    while (transport.requests.length + refusedSoFar < 50) {
      if (Date.now() > deadline) throw new Error('reservations did not finish');
      await new Promise((r) => setTimeout(r, 10));
    }
    // The invariant: with every hold open at once, no more calls run than the route limit fits.
    expect(transport.requests.length).toBe(10);
    open();
    const results = await settled;
    expect(transport.requests.length).toBe(10);
    const refused = results.filter(
      (r) => r.status === 'rejected' && (r.reason as LlmGatewayError).code === 'over_budget',
    );
    expect(refused).toHaveLength(40);
    // Settled spend is shared: after the day's real cost, the route is still capped.
    const openHolds = await tdb.pool.query<{ n: string }>(
      "SELECT count(*) AS n FROM llm_reservations WHERE state = 'open'",
    );
    expect(Number(openHolds.rows[0]?.n)).toBe(0);
    const spent = await tdb.pool.query<{ s: string }>(
      "SELECT spent_micros AS s FROM llm_spend_days WHERE route = 'extractKnockouts'",
    );
    expect(Number(spent.rows[0]?.s)).toBeGreaterThan(0);
    expect(Number(spent.rows[0]?.s)).toBeLessThanOrEqual(limits.routeDailyMicros.extractKnockouts);
  });

  it('shares shared-route answers across processes and never stores per-user ones (AC 2, 4)', async () => {
    const transport = fakeTransport((req) =>
      req.route === 'extractKnockouts' ? ok : reply({ answer: 'a' }),
    );
    const limits = { userDailyMicros: 1e6, routeDailyMicros: {}, defaultRouteDailyMicros: 1e9 };
    const make = (data: DataAccessHandle): Gateway =>
      createGateway({
        consent: allowAllConsent(),
        transport,
        ledger: createMemoryLedger(),
        budget: createDbBudget(data),
        cache: createDbSharedCache(data, { perUser: createMemoryCache() }),
        limits,
      });
    const [g1, g2] = [make(p1), make(p2)];
    const job = { description: 'Shared cache probe posting.' };
    const first = await g1.run(publicRoute, { userId: null }, job);
    const second = await g2.run(publicRoute, { userId: null }, job);
    expect(first.cacheHit).toBe(false);
    expect(second).toMatchObject({ cacheHit: true, output: first.output });
    expect(transport.requests.filter((r) => r.route === 'extractKnockouts')).toHaveLength(1);

    // A per-user route stays in its own process and never reaches the shared table.
    await g1.run(userRoute, { userId: USER_A }, { question: 'q', facts: [] });
    const again = await g2.run(userRoute, { userId: USER_A }, { question: 'q', facts: [] });
    expect(again.cacheHit).toBe(false);
    const keys = await tdb.pool.query<{ cache_key: string; route: string }>(
      'SELECT cache_key, route FROM llm_response_cache',
    );
    expect(keys.rows.every((r) => r.cache_key.startsWith('shared:'))).toBe(true);
    expect(new Set(keys.rows.map((r) => r.route))).toEqual(new Set(['extractKnockouts']));
  });
});
