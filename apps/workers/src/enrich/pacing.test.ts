/**
 * Budget pacing (T-713 design section 6) and the AC 4 simulation: 14 days of discovery against a
 * $50 route day, through the real gateway with the T-712 in-process budget, a fake transport with
 * fixed usage and a fake clock. Pacing must keep the day under its limit, drain the in-demand
 * backlog, and never let an `over_budget` error reach the pass.
 */
import { allowAllConsent } from '@autopilot/llm-gateway/testing';
import {
  ROUTING_TABLE,
  createGateway,
  createMemoryBudget,
  createMemoryLedger,
  createMemoryRouteSpend,
  extractKnockouts,
  extractRequirements,
  isLlmError,
  type ModelTransport,
  type TransportRequest,
} from '@autopilot/llm-gateway';
import { describe, expect, it as vitestIt } from 'vitest';
import {
  BATCH_PRICE_FACTOR,
  DEFAULT_DEMAND_SHARE,
  PACING_SHARE,
  demandShare,
  pacedClaimLimit,
  spendForecastMicros,
  worstCasePerJobMicros,
} from './pacing.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const WORST = worstCasePerJobMicros(
  (['extractRequirements', 'extractKnockouts'] as const).map((r) => ({
    model: ROUTING_TABLE[r].model,
    maxTokens: ROUTING_TABLE[r].maxTokens,
  })),
);

describe('pacedClaimLimit', () => {
  it('claims 80% of what is left over a job worst case, never more than asked', () => {
    expect(
      pacedClaimLimit({
        remainingMicros: 1_000_000,
        worstCasePerJobMicros: 10_000,
        requested: 500,
      }),
    ).toBe(Math.floor((1_000_000 * PACING_SHARE) / 10_000));
    expect(
      pacedClaimLimit({ remainingMicros: 1_000_000, worstCasePerJobMicros: 10_000, requested: 7 }),
    ).toBe(7);
  });
  it('claims nothing when the budget cannot cover one job, or is spent', () => {
    expect(
      pacedClaimLimit({ remainingMicros: 12_000, worstCasePerJobMicros: 10_000, requested: 50 }),
    ).toBe(0);
    expect(
      pacedClaimLimit({ remainingMicros: 0, worstCasePerJobMicros: 10_000, requested: 50 }),
    ).toBe(0);
    expect(() =>
      pacedClaimLimit({ remainingMicros: 1, worstCasePerJobMicros: 0, requested: 1 }),
    ).toThrow();
  });
});

describe('spendForecastMicros', () => {
  const base = {
    settledTodayMicros: 1_000_000,
    pending: 1_000,
    basicInDemand: 100,
    demandShare: 0.15,
    meanCostPerJobMicros: 20_000,
    batchShare: 0,
  };
  it('adds the in-demand backlog at the mean cost to what is settled', () => {
    expect(spendForecastMicros(base)).toBe(1_000_000 + (1_000 * 0.15 + 100) * 20_000);
  });
  it('bills the batch share at half price', () => {
    const half = spendForecastMicros({ ...base, batchShare: 1 });
    expect(half).toBe(1_000_000 + 250 * 20_000 * BATCH_PRICE_FACTOR);
  });
  it('measures the demand share from written jobs, with a default before any', () => {
    expect(demandShare(200, 30)).toBe(0.15);
    expect(demandShare(0, 0)).toBe(DEFAULT_DEMAND_SHARE);
  });
});

describe('AC 4 simulation: 14 days at $50 a day', () => {
  const DAYS = 14;
  const LIMIT = 50_000_000;
  const USAGE = { inputTokens: 2_500, outputTokens: 600, cacheReadTokens: 0, cacheWriteTokens: 0 };

  it('never overspends, drains the in-demand backlog by day 5, and never sees over_budget', async () => {
    let day = 0;
    const clock = () => new Date(Date.UTC(2026, 0, 1 + day, 12));
    const routeSpend = createMemoryRouteSpend();
    const ledger = createMemoryLedger();
    const transport: ModelTransport = {
      kind: 'replay',
      send(req: TransportRequest) {
        const body =
          req.route === 'extractRequirements'
            ? { requirements: [], seniority: null }
            : { knockouts: [] };
        return Promise.resolve({
          text: JSON.stringify(body),
          stopReason: 'end_turn' as const,
          refusalCategory: null,
          usage: USAGE,
        });
      },
    };
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport,
      ledger,
      routeSpend,
      budget: createMemoryBudget({ userSpent: () => Promise.resolve(0), routeSpend }),
      limits: {
        userDailyMicros: 1_000_000,
        routeDailyMicros: {},
        defaultRouteDailyMicros: LIMIT,
      },
      now: clock,
    });
    const spentToday = async (route: 'extractRequirements' | 'extractKnockouts') =>
      routeSpend.spentSince(route, clock());

    let backlog = 0; // in-demand jobs waiting for the model
    let nextJob = 0;
    let overBudget = 0;
    const backlogAtDayEnd: number[] = [];
    const spendPerDay: number[] = [];

    for (day = 0; day < DAYS; day += 1) {
      backlog += Math.round((day === 0 ? 20_000 : 3_000) * 0.15);
      for (let pass = 0; pass < 500; pass += 1) {
        const remaining = Math.min(
          LIMIT - (await spentToday('extractRequirements')),
          LIMIT - (await spentToday('extractKnockouts')),
        );
        const n = pacedClaimLimit({
          remainingMicros: remaining,
          worstCasePerJobMicros: WORST,
          requested: Math.min(backlog, 200),
        });
        if (n === 0) break;
        for (let i = 0; i < n; i += 1) {
          nextJob += 1;
          const input = { title: 'Engineer', description: `Posting ${String(nextJob)}` };
          try {
            await gateway.run(extractRequirements, { userId: null }, input);
            await gateway.run(extractKnockouts, { userId: null }, input);
          } catch (err) {
            if (isLlmError(err, 'over_budget')) overBudget += 1;
            else throw err;
          }
        }
        backlog -= n;
      }
      backlogAtDayEnd.push(backlog);
      spendPerDay.push(
        Math.max(await spentToday('extractRequirements'), await spentToday('extractKnockouts')),
      );
    }

    expect(overBudget).toBe(0);
    // Each route has its own $50 day; the busier of the two never passes it, on any day.
    for (const d of spendPerDay) expect(d).toBeLessThanOrEqual(LIMIT);
    expect(Math.max(...spendPerDay)).toBeGreaterThan(0);
    // In-demand inflow is 450 a day; from day 5 on the backlog stays under one day of it.
    for (const b of backlogAtDayEnd.slice(5)) expect(b).toBeLessThan(450);
    expect(ledger.rows.filter((r) => r.outcome === 'over_budget')).toHaveLength(0);
  }, 120_000);
});
