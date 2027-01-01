/** T-980 part 1: a user's limit comes from the plan, per share, and fails closed. */
import { allowAllConsent } from '../testing.js';
import { describe, expect, it as vitestIt } from 'vitest';
import {
  createMemoryBudget,
  routeShare,
  userLimitFor,
  type BudgetRequest,
  type BudgetStore,
  type UserLimitsPort,
} from '../budget.js';
import { LlmGatewayError } from '../errors.js';
import { createGateway } from '../gateway.js';
import { createMemoryLedger } from '../ledger.js';
import {
  BACKGROUND_SHARE_MICROS,
  USER_LIMIT_CEILING_MICROS,
  userLimitsForDailyCap,
} from '../plan-limits.js';
import { ROUTING_TABLE, type RouteName } from '../routing.js';
import { fakeTransport, reply, userRoute, USER_A } from './support.js';
import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);

describe('user limits from the plan (T-980 D2)', () => {
  it('computes the table of the design from the daily cap (T-980 AC 1)', () => {
    expect(userLimitsForDailyCap(3)).toEqual({
      peopleMicros: 800_000,
      backgroundMicros: BACKGROUND_SHARE_MICROS,
    });
    expect(userLimitsForDailyCap(25)).toEqual({
      peopleMicros: 3_000_000,
      backgroundMicros: 500_000,
    });
  });

  it('grows with the cap, is cut at the ceiling, and refuses a bad cap', () => {
    expect(userLimitsForDailyCap(26).peopleMicros).toBeGreaterThan(
      userLimitsForDailyCap(25).peopleMicros,
    );
    expect(userLimitsForDailyCap(1000).peopleMicros).toBe(USER_LIMIT_CEILING_MICROS);
    expect(() => userLimitsForDailyCap(-1)).toThrow();
    expect(() => userLimitsForDailyCap(1.5)).toThrow();
  });

  it('gives the background share the same amount on every plan', () => {
    expect(userLimitsForDailyCap(0).backgroundMicros).toBe(
      userLimitsForDailyCap(25).backgroundMicros,
    );
  });
});

describe('every route says whose money it spends (T-980 D1)', () => {
  const background: RouteName[] = [
    'rerankMatches',
    'classifyEmail',
    'extractRequirements',
    'extractKnockouts',
    'extractJobFacts',
    'draftOutreach',
    'draftFollowUp',
    'draftPost',
    'weeklyStrategyNarrative',
  ];
  it('puts what runs by itself in the background share and the rest with the people', () => {
    for (const name of Object.keys(ROUTING_TABLE) as RouteName[])
      expect(routeShare(name), name).toBe(background.includes(name) ? 'background' : 'people');
  });
  it('picks the limit of the share', () => {
    const l = { peopleMicros: 3, backgroundMicros: 1 };
    expect(userLimitFor(l, 'people')).toBe(3);
    expect(userLimitFor(l, 'background')).toBe(1);
  });
});

describe('gateway: the limit handed to the budget', () => {
  const noLimits = { userDailyMicros: 7, routeDailyMicros: {}, defaultRouteDailyMicros: 1e12 };
  function setup(userLimits?: UserLimitsPort) {
    const reserves: BudgetRequest[] = [];
    const inner = createMemoryBudget({ userSpent: () => Promise.resolve(0) });
    const budget: BudgetStore = {
      reserve(req) {
        reserves.push(req);
        return inner.reserve(req);
      },
      settle: (h, n) => inner.settle(h, n),
      release: (h) => inner.release(h),
    };
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: fakeTransport(() => reply({ answer: 'x' })),
      ledger: createMemoryLedger(),
      budget,
      limits: noLimits,
      ...(userLimits === undefined ? {} : { userLimits }),
    });
    return { reserves, gateway };
  }

  it('uses the plan limit of the route share when a port is given', async () => {
    const { reserves, gateway } = setup({
      forUser: () => Promise.resolve({ peopleMicros: 3_000_000, backgroundMicros: 500_000 }),
    });
    await gateway
      .run(userRoute, { userId: USER_A }, { question: 'q', facts: ['f'] })
      .catch(() => undefined);
    expect(reserves[0]?.share).toBe('people');
    expect(reserves[0]?.userLimitMicros).toBe(3_000_000);
  });

  it('keeps the single limit without a port', async () => {
    const { reserves, gateway } = setup();
    await gateway
      .run(userRoute, { userId: USER_A }, { question: 'q', facts: ['f'] })
      .catch(() => undefined);
    expect(reserves[0]?.userLimitMicros).toBe(7);
  });

  it('refuses the call when the plan cannot be read, and never reaches the budget (T-980 AC 5)', async () => {
    const { reserves, gateway } = setup({ forUser: () => Promise.reject(new Error('db down')) });
    const err = await gateway
      .run(userRoute, { userId: USER_A }, { question: 'q', facts: ['f'] })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmGatewayError);
    expect((err as LlmGatewayError).code).toBe('budget_unavailable');
    expect(reserves).toHaveLength(0);
  });
});
