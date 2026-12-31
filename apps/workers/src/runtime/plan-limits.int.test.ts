/**
 * T-980 AC 1 on real Postgres: a plan's daily applications fit the user's people share at the
 * estimated cost per draft, with the real worst-case hold of each of the three routes taken first.
 * The limits come from the entitlement row, read in the user's own transaction.
 */
import { planEntitlements, type PlanKey } from '@autopilot/core';
import type { DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import {
  createDbBudget,
  createPlanLimits,
  estimateTokens,
  ROUTING_TABLE,
  routeShare,
  userLimitFor,
  worstCaseMicros,
  type RouteName,
} from '@autopilot/llm-gateway';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/** The three routes of one application, with a prompt of about 6,000 tokens each. */
const DRAFT: readonly { route: RouteName; actual: number }[] = [
  { route: 'tailorResume', actual: 40_000 },
  { route: 'coverLetter', actual: 25_000 },
  { route: 'answerFreeText', actual: 15_000 },
]; // $0.08 in all: DRAFT_COST_MICROS
const PROMPT = 'x'.repeat(6_000 * 3);

describe.skipIf(DATABASE_URL === undefined)('plan limits and drafts (T-980 AC 1)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const newUser = async (plan: PlanKey): Promise<string> => {
    const id = randomUUID();
    await tdb.pool.query(
      "INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $2 || '@x.test')",
      [id, `wos_${id}`],
    );
    const e = planEntitlements(plan);
    await tdb.pool.query(
      `INSERT INTO entitlements (user_id, plan_key, catalog_version, daily_cap, weekly_cap,
                                 voice_minutes_month, agent_drafts_week, source)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'free_default')`,
      [
        id,
        e.planKey,
        e.catalogVersion,
        e.dailyCap,
        e.weeklyCap,
        e.voiceMinutesMonth,
        e.agentDraftsWeek,
      ],
    );
    return id;
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
  });
  afterAll(async () => {
    await tdb.drop();
  });

  // A route a person waits for takes the people share; the day's draft routes are all of those.
  it('keeps the draft routes in the people share', () => {
    for (const { route } of DRAFT) expect(routeShare(route)).toBe('people');
    expect(Object.keys(ROUTING_TABLE)).toContain('rerankMatches');
  });

  it.each([
    ['pro', 25],
    ['free', 3],
  ] as const)('a %s user drafts %i applications a day at the estimated cost', async (plan, cap) => {
    const user = await newUser(plan);
    const limits = await createPlanLimits(data).forUser(user);
    expect(limits.peopleMicros).toBeGreaterThanOrEqual(cap * 80_000 * 1.25);
    const budget = createDbBudget(data);
    const at = new Date();
    const hold = async (route: RouteName) => {
      const worst = worstCaseMicros(
        ROUTING_TABLE[route].model,
        estimateTokens(PROMPT),
        ROUTING_TABLE[route].maxTokens,
      );
      return budget.reserve({
        userId: user,
        route,
        share: routeShare(route),
        worstMicros: worst,
        userLimitMicros: userLimitFor(limits, routeShare(route)),
        routeLimitMicros: 1e9,
        at,
      });
    };
    for (let app = 0; app < cap; app += 1)
      for (const { route, actual } of DRAFT) {
        const d = await hold(route);
        if (!d.ok)
          throw new Error(
            `application ${String(app + 1)} of ${String(cap)}: ${route} refused (${d.denied})`,
          );
        await budget.settle(d.hold, actual);
      }
    // The day's allowance is not unlimited: far past the cap a draft is refused as the user's own limit.
    let refused = false;
    for (let i = 0; i < 200 && !refused; i += 1) {
      const d = await hold('tailorResume');
      if (!d.ok) refused = d.denied === 'user';
      else await budget.settle(d.hold, 40_000);
    }
    expect(refused).toBe(true);
  });
});
