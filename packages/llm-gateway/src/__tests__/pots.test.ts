/** T-980 part 2: the ceiling cut into pots, route limits that follow active people, and the alarm. */
import { allowAllConsent } from '../testing.js';
import {
  EmfMetricExporter,
  initMetrics,
  metricDimensionSets,
  type MetricsHandle,
} from '@autopilot/observability';
import { EMF_DIMENSION_SETS } from '@autopilot/observability/alert-rules';
import { originIt } from '@autopilot/observability/testing';
import { afterEach, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import {
  ACTIVE_USERS_REFRESH_MS,
  ACTIVE_USERS_STALE_MS,
  createActiveUsers,
} from '../active-users.js';
import {
  createMemoryBudget,
  routeShare,
  type BudgetRequest,
  type BudgetStore,
  type BudgetDecision,
} from '../budget.js';
import type { LlmGatewayError } from '../errors.js';
import { createGateway } from '../gateway.js';
import { createMemoryLedger } from '../ledger.js';
import { MAX_CEILING_USD, PER_ACTIVE_MICROS, potLimits, routeLimitWithUsers } from '../pots.js';
import { ROUTING_TABLE, type RouteName } from '../routing.js';
import { fakeTransport, publicRoute, reply, userRoute, USER_A } from './support.js';

const it = originIt(vitestIt);
const base = { userDailyMicros: 1e12, routeDailyMicros: {}, defaultRouteDailyMicros: 50_000_000 };

describe('the ceiling is cut into pots (T-980 AC 3)', () => {
  it('cuts $400 into $280, $96 and $24', () => {
    expect(potLimits(400)).toEqual({
      peopleMicros: 280_000_000,
      backgroundMicros: 96_000_000,
      visitorsMicros: 24_000_000,
    });
  });
  it('never hands out more than the ceiling, for any ceiling', () => {
    for (const usd of [0.000001, 0.7, 10, 25, 333.33, 400, MAX_CEILING_USD]) {
      const p = potLimits(usd);
      expect(p.peopleMicros + p.backgroundMicros + p.visitorsMicros).toBeLessThanOrEqual(
        Math.round(usd * 1_000_000),
      );
    }
  });
  it('refuses a missing, zero, negative or too large ceiling', () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, MAX_CEILING_USD + 1])
      expect(() => potLimits(bad), String(bad)).toThrow();
  });
});

describe('route limits follow the number of active people (T-980 AC 3)', () => {
  const pots = potLimits(400);
  it('starts at the base for 0 people and grows with them', () => {
    expect(routeLimitWithUsers(base, 'tailorResume', 0, pots)).toBe(50_000_000);
    expect(routeLimitWithUsers(base, 'tailorResume', 1_000, pots)).toBe(
      50_000_000 + 1_000 * (PER_ACTIVE_MICROS.tailorResume ?? 0),
    );
  });
  it('is cut at the pot of its share, and never above it', () => {
    expect(routeLimitWithUsers(base, 'tailorResume', 10_000_000, pots)).toBe(pots.peopleMicros);
    expect(routeLimitWithUsers(base, 'rerankMatches', 10_000_000, pots)).toBe(
      pots.backgroundMicros,
    );
  });
  it('lets routes that read postings for everybody ignore the number of people', () => {
    expect(routeLimitWithUsers(base, 'extractRequirements', 5_000, pots)).toBe(50_000_000);
  });
  it('treats a bad count as 0, so a fault never raises a limit', () => {
    for (const bad of [-5, Number.NaN, Number.POSITIVE_INFINITY * 0])
      expect(routeLimitWithUsers(base, 'tailorResume', bad, pots)).toBe(50_000_000);
  });
  it('never gives any route more than its pot, for every route', () => {
    for (const r of Object.keys(ROUTING_TABLE) as RouteName[]) {
      const pot = routeShare(r) === 'people' ? pots.peopleMicros : pots.backgroundMicros;
      expect(routeLimitWithUsers(base, r, 1e9, pots), r).toBeLessThanOrEqual(pot);
    }
  });
});

describe('the number of active people (T-980 AC 3)', () => {
  it('reads at most every five minutes, and keeps the last number through a fault for an hour, then 0', async () => {
    let t = 0;
    let n = 1_000;
    let fail = false;
    let reads = 0;
    const port = createActiveUsers(
      () => {
        reads += 1;
        return fail ? Promise.reject(new Error('db down')) : Promise.resolve(n);
      },
      () => t,
    );
    expect(await port.current()).toBe(1_000);
    n = 2_000;
    t += ACTIVE_USERS_REFRESH_MS - 1;
    expect(await port.current()).toBe(1_000);
    expect(reads).toBe(1);
    t += 1;
    expect(await port.current()).toBe(2_000);
    fail = true;
    t += ACTIVE_USERS_REFRESH_MS;
    expect(await port.current()).toBe(2_000); // fault: the last number is kept
    t += ACTIVE_USERS_STALE_MS;
    expect(await port.current()).toBe(0); // an hour without a read: back to the base
  });
  it('is 0 when the very first read fails', async () => {
    const port = createActiveUsers(
      () => Promise.reject(new Error('down')),
      () => 0,
    );
    expect(await port.current()).toBe(0);
  });
});

describe('the alarm comes before the first refusal (T-980 AC 4)', () => {
  type Doc = Record<string, unknown>;
  let docs: Doc[];
  let meters: MetricsHandle;
  beforeEach(() => {
    docs = [];
    meters = initMetrics({
      mode: 'emf',
      service: 'workers',
      intervalMs: 3_600_000,
      exporter: new EmfMetricExporter({ write: (l) => docs.push(JSON.parse(l) as Doc) }),
    });
  });
  afterEach(async () => {
    await meters.shutdown();
  });

  /** A budget store that reports how full the route and the pot are. */
  const filled = (route: number, pot: number | null): BudgetStore => {
    const inner = createMemoryBudget({ userSpent: () => Promise.resolve(0) });
    return {
      async reserve(req: BudgetRequest): Promise<BudgetDecision> {
        const d = await inner.reserve(req);
        return d.ok ? { ...d, routePermille: route, potPermille: pot } : d;
      },
      settle: (h, n) => inner.settle(h, n),
      release: (h) => inner.release(h),
    };
  };
  const logs: Record<string, unknown>[] = [];
  const run = async (route: number, pot: number | null, at = new Date()) => {
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: fakeTransport(() => reply({ knockouts: [] })),
      ledger: createMemoryLedger(),
      budget: filled(route, pot),
      limits: base,
      now: () => at,
      logger: {
        warn: (_m: string, f?: Record<string, unknown>) => void logs.push(f ?? {}),
        error: () => undefined,
      },
    });
    await gateway.run(publicRoute, { userId: null }, { description: `job ${String(logs.length)}` });
    await meters.forceFlush();
  };
  const count = () =>
    docs
      .filter((d) => 'llm.budget.near_limit' in d)
      .reduce((s, d) => s + Number(d['llm.budget.near_limit']), 0);

  it('counts nothing at 69% and one at 70%, for a route and for a pot', async () => {
    await run(699, 699);
    expect(count()).toBe(0);
    await run(700, 100);
    expect(count()).toBe(1);
    await run(100, 700);
    expect(count()).toBe(2);
    await run(900, 900);
    expect(count()).toBe(4);
  });
  it('writes one log line per route or pot and hour, with no user id', async () => {
    logs.length = 0;
    const hour = new Date('2031-03-04T05:10:00Z');
    await run(750, 800, hour);
    await run(760, 810, new Date(hour.getTime() + 60_000));
    const near = logs.filter((l) => l['event'] === 'llm.budget_near_limit');
    expect(near).toHaveLength(2); // the route and the pot, once each
    expect(JSON.stringify(near)).not.toContain(USER_A);
  });
  it('publishes the dimension sets the alarm reads', () => {
    expect(metricDimensionSets('llm.budget.near_limit')).toEqual(
      EMF_DIMENSION_SETS['llm.budget.near_limit'],
    );
  });
});

describe('a refusal says whose limit it was (T-980 D8)', () => {
  const gatewayWith = (limits: typeof base) =>
    createGateway({
      consent: allowAllConsent(),
      transport: fakeTransport(() => reply({ answer: 'a' })),
      ledger: createMemoryLedger(),
      limits,
    });
  it('calls the person\'s own limit "user" and the product\'s "product"', async () => {
    const mine = await gatewayWith({ ...base, userDailyMicros: 1 })
      .run(userRoute, { userId: USER_A }, { question: 'q', facts: [] })
      .catch((e: unknown) => e);
    expect((mine as LlmGatewayError).limit).toBe('user');
    const ours = await gatewayWith({ ...base, defaultRouteDailyMicros: 1 })
      .run(userRoute, { userId: USER_A }, { question: 'q', facts: [] })
      .catch((e: unknown) => e);
    expect((ours as LlmGatewayError).code).toBe('over_budget');
    expect((ours as LlmGatewayError).limit).toBe('product');
  });
});
