/** T-712 part 2: budget holds are taken before the call and settled or released after it. */
import { allowAllConsent } from '../testing.js';
import { describe, expect, it as vitestIt, vi } from 'vitest';
import {
  createMemoryBudget,
  type BudgetHold,
  type BudgetRequest,
  type BudgetStore,
} from '../budget.js';
import { LlmGatewayError } from '../errors.js';
import { createGateway } from '../gateway.js';
import { createMemoryLedger } from '../ledger.js';
import { createLimiter } from '../resilience.js';
import { fakeTransport, publicRoute, reply, USAGE, userRoute, USER_A } from './support.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const job = { description: 'Must be authorized to work in the US.' };
const ok = reply({ knockouts: ['US work authorization'] });

interface Spy extends BudgetStore {
  readonly reserves: BudgetRequest[];
  readonly settled: [BudgetHold, number][];
  readonly released: BudgetHold[];
}

function spy(inner: BudgetStore): Spy {
  const reserves: BudgetRequest[] = [];
  const settled: [BudgetHold, number][] = [];
  const released: BudgetHold[] = [];
  return {
    reserves,
    settled,
    released,
    reserve(req) {
      reserves.push(req);
      return inner.reserve(req);
    },
    async settle(hold, n) {
      settled.push([hold, n]);
      await inner.settle(hold, n);
    },
    async release(hold) {
      released.push(hold);
      await inner.release(hold);
    },
  };
}

const memoryBudget = () => createMemoryBudget({ userSpent: () => Promise.resolve(0) });
const noLimits = { userDailyMicros: 1e12, routeDailyMicros: {}, defaultRouteDailyMicros: 1e12 };

async function worstOf(input: { description: string } = job): Promise<number> {
  const budget = spy(memoryBudget());
  const gateway = createGateway({
    consent: allowAllConsent(),
    transport: fakeTransport(() => ok),
    ledger: createMemoryLedger(),
    budget,
    limits: noLimits,
  });
  await gateway.run(publicRoute, { userId: null }, input);
  const worst = budget.reserves[0]?.worstMicros;
  if (worst === undefined) throw new Error('no reservation');
  return worst;
}

describe('gateway: budget holds (T-712 AC 1)', () => {
  it('lets at most the calls that fit reach the model when 50 run at once', async () => {
    const worst = await worstOf({ description: 'job 00' });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    // The model is slow: every admitted call is in flight when the others reserve.
    const transport = fakeTransport(async () => {
      await gate;
      return ok;
    });
    const ledger = createMemoryLedger();
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport,
      ledger,
      budget: memoryBudget(),
      limits: { ...noLimits, routeDailyMicros: { extractKnockouts: worst * 10 + worst - 1 } },
    });
    const calls = Array.from({ length: 50 }, (_, i) =>
      gateway.run(
        publicRoute,
        { userId: null },
        { description: `job ${String(i).padStart(2, '0')}` },
      ),
    );
    let done = 0;
    for (const c of calls)
      void c.then(
        () => (done += 1),
        () => (done += 1),
      );
    const settled = Promise.allSettled(calls);
    // At most 10 fit, so while the model is held at least 40 must already be refused. Waiting for
    // that event, not a clock (T-814): if more were admitted, this never holds and the test fails.
    await vi.waitFor(() => {
      expect(done).toBeGreaterThanOrEqual(calls.length - 10);
    });
    release();
    const results = await settled;
    expect(transport.requests.length).toBeLessThanOrEqual(10);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(transport.requests.length);
    const refused = results.filter(
      (r) => r.status === 'rejected' && (r.reason as LlmGatewayError).code === 'over_budget',
    );
    expect(refused).toHaveLength(50 - transport.requests.length);
    // One ledger row per logical call.
    expect(ledger.rows).toHaveLength(50);
  });

  it('settles a successful call with its real cost', async () => {
    const budget = spy(memoryBudget());
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: fakeTransport(() => ok),
      ledger: createMemoryLedger(),
      budget,
      limits: noLimits,
    });
    const r = await gateway.run(publicRoute, { userId: null }, job);
    expect(budget.settled).toEqual([[{ id: 'mem-1', userId: null }, r.costUsdMicros]]);
    expect(budget.released).toEqual([]);
    expect(r.costUsdMicros).toBeGreaterThan(0);
  });

  it('releases the hold when the provider fails without spending', async () => {
    const budget = spy(memoryBudget());
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: fakeTransport(() => {
        throw new LlmGatewayError('permanent', 'bad request', 'extractKnockouts');
      }),
      ledger: createMemoryLedger(),
      budget,
      limits: noLimits,
    });
    await expect(gateway.run(publicRoute, { userId: null }, job)).rejects.toMatchObject({
      code: 'permanent',
    });
    expect(budget.released).toHaveLength(1);
    expect(budget.settled).toEqual([]);
  });

  it('releases the hold of a call that times out in the concurrency queue', async () => {
    // The hold is taken before the limiter, so a call that never gets a slot must give its hold
    // back; otherwise a busy process would keep shared budget reserved for nothing.
    const budget = spy(memoryBudget());
    let open: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      open = r;
    });
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: fakeTransport(async () => {
        await gate;
        return ok;
      }),
      ledger: createMemoryLedger(),
      budget,
      limits: noLimits,
      limiter: createLimiter({ maxConcurrent: 1, maxQueueMs: 1 }),
      retry: { maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0, maxRetryAfterMs: 0 },
    });
    const first = gateway.run(publicRoute, { userId: null }, job);
    // The second call holds budget, then waits behind the first for a slot and times out.
    await expect(
      gateway.run(publicRoute, { userId: null }, { description: 'Must hold a US visa.' }),
    ).rejects.toMatchObject({ code: 'transient' });
    expect(budget.reserves).toHaveLength(2);
    expect(budget.released).toHaveLength(1);
    expect(budget.settled).toEqual([]);
    open();
    await first;
    expect(budget.settled).toHaveLength(1);
  });

  it('settles a call whose reply is rejected with the tokens it spent', async () => {
    const budget = spy(memoryBudget());
    const ledger = createMemoryLedger();
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: fakeTransport(() => reply({ wrong: true })),
      ledger,
      budget,
      limits: noLimits,
    });
    await expect(gateway.run(publicRoute, { userId: null }, job)).rejects.toMatchObject({
      code: 'schema_invalid',
    });
    expect(budget.settled).toHaveLength(1);
    expect(budget.settled[0]?.[1]).toBe(ledger.rows[0]?.costUsdMicros);
    expect(ledger.rows).toHaveLength(1);
  });

  it('fails closed when the budget store is down, and never calls the model', async () => {
    const transport = fakeTransport(() => ok);
    const ledger = createMemoryLedger();
    const down: BudgetStore = {
      reserve: () => Promise.reject(new Error('db down')),
      settle: () => Promise.resolve(),
      release: () => Promise.resolve(),
    };
    const gateway = createGateway({ consent: allowAllConsent(), transport, ledger, budget: down });
    await expect(
      gateway.run(userRoute, { userId: USER_A }, { question: 'q', facts: [] }),
    ).rejects.toMatchObject({ code: 'budget_unavailable' });
    expect(transport.requests).toHaveLength(0);
    expect(ledger.rows).toMatchObject([{ outcome: 'budget_unavailable' }]);
  });

  it('still returns the answer and one ledger row when settling fails', async () => {
    const inner = memoryBudget();
    const flaky: BudgetStore = {
      reserve: (req) => inner.reserve(req),
      settle: () => Promise.reject(new Error('db blip')),
      release: () => Promise.reject(new Error('db blip')),
    };
    const ledger = createMemoryLedger();
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: fakeTransport(() => reply({ answer: 'a' }, { usage: USAGE })),
      ledger,
      budget: flaky,
      limits: noLimits,
    });
    await expect(
      gateway.run(userRoute, { userId: USER_A }, { question: 'q', facts: [] }),
    ).resolves.toMatchObject({ output: { answer: 'a' } });
    expect(ledger.rows).toMatchObject([{ outcome: 'ok' }]);
  });

  it('reports a failed settle and retries it once off the request path', async () => {
    const inner = memoryBudget();
    let settles = 0;
    const flaky: BudgetStore = {
      reserve: (req) => inner.reserve(req),
      settle: (h, n) => {
        settles += 1;
        return settles === 1 ? Promise.reject(new Error('db blip')) : inner.settle(h, n);
      },
      release: (h) => inner.release(h),
    };
    const errors: { msg: string; fields: unknown }[] = [];
    const logger = {
      warn: () => undefined,
      error: (msg: string, fields?: unknown) => {
        errors.push({ msg, fields });
      },
    };
    let wake: () => void = () => undefined;
    const slept = new Promise<void>((r) => {
      wake = r;
    });
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: fakeTransport(() => reply({ answer: 'a' }, { usage: USAGE })),
      ledger: createMemoryLedger(),
      budget: flaky,
      limits: noLimits,
      logger,
      sleep: () => slept,
    });
    await gateway.run(userRoute, { userId: USER_A }, { question: 'q', facts: [] });
    expect(settles).toBe(1);
    expect(errors).toMatchObject([
      { fields: { event: 'llm.budget_settle_failed', route: userRoute.name, attempt: 1 } },
    ]);
    wake();
    await new Promise<void>((r) => setImmediate(r));
    expect(settles).toBe(2);
    expect(errors).toHaveLength(1);
  });

  it('passes the user, route and limits to the store', async () => {
    const budget = spy(memoryBudget());
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: fakeTransport(() => reply({ answer: 'a' })),
      ledger: createMemoryLedger(),
      budget,
      limits: { userDailyMicros: 5_000_000, routeDailyMicros: {}, defaultRouteDailyMicros: 7e7 },
    });
    await gateway.run(userRoute, { userId: USER_A }, { question: 'q', facts: [] });
    expect(budget.reserves[0]).toMatchObject({
      userId: USER_A,
      route: userRoute.name,
      userLimitMicros: 5_000_000,
      routeLimitMicros: 7e7,
    });
  });
});
