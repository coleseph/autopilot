/**
 * T-980 part 2 over Postgres: the pots add up to the ceiling and a pot never takes from another;
 * route limits follow the active people the database counts; two processes share one atomic budget.
 */
import { type DataAccessHandle } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { originIt } from '@autopilot/observability/testing';
import { createDbActiveUsers } from '../active-users.js';
import { DEFAULT_LIMITS, routeShare, type BudgetRequest } from '../budget.js';
import { createDbBudget } from '../db-budget.js';
import { potLimits, PER_ACTIVE_MICROS, potFor } from '../pots.js';
import { createRouteLimits } from '../route-limits.js';
import type { RouteName } from '../routing.js';

const it = originIt(vitestIt);

describe.skipIf(DATABASE_URL === undefined)('T-980 pots over Postgres', () => {
  let tdb: TestDatabase;
  let p1: DataAccessHandle;
  let p2: DataAccessHandle;
  const pots = potLimits(1); // a $1 ceiling: $0.70 people, $0.24 background, $0.06 visitors

  const user = async (): Promise<string> => {
    const id = randomUUID();
    await tdb.pool.query(
      "INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $2 || '@x.test')",
      [id, `wos_${id}`],
    );
    return id;
  };
  const req = (userId: string | null, route: RouteName, worst: number): BudgetRequest => ({
    userId,
    route,
    share: routeShare(route),
    worstMicros: worst,
    userLimitMicros: 10_000_000,
    routeLimitMicros: 900_000_000,
    potLimitMicros: potFor(pots, routeShare(route)),
    at: new Date(),
  });

  beforeAll(async () => {
    tdb = await createTestDatabase();
    p1 = await loginDataAccess(tdb, 'worker', { max: 8 });
    p2 = await loginDataAccess(tdb, 'worker', { max: 8 });
  });
  afterAll(async () => {
    await p1.close();
    await p2.close();
    await tdb.drop();
  });

  it('keeps both pots under the ceiling with 50 calls at once from two processes (T-980 AC 3)', async () => {
    const [a, b] = [createDbBudget(p1), createDbBudget(p2)];
    const u = await user();
    const calls = Array.from({ length: 50 }, (_, i) => {
      const store = i % 2 === 0 ? a : b;
      return i % 3 === 0
        ? store.reserve(req(u, 'tailorResume', 100_000)) // people pot: $0.70 holds 7
        : store.reserve(req(u, 'rerankMatches', 40_000)); // background pot: $0.24 holds 6
    });
    const results = await Promise.all(calls);
    const heldPeople = results.filter((r, i) => r.ok && i % 3 === 0).length;
    const heldBackground = results.filter((r, i) => r.ok && i % 3 !== 0).length;
    expect(heldPeople * 100_000).toBeLessThanOrEqual(pots.peopleMicros);
    expect(heldBackground * 40_000).toBeLessThanOrEqual(pots.backgroundMicros);
    expect(heldPeople).toBe(7);
    expect(heldBackground).toBe(6);
    expect(heldPeople * 100_000 + heldBackground * 40_000).toBeLessThanOrEqual(
      pots.peopleMicros + pots.backgroundMicros + pots.visitorsMicros,
    );
  });

  it('the v1 reserve core refuses the pot names, so no caller can write a pot row as a route (T-980 AC 3)', async () => {
    for (const route of ['pot_people', 'pot_background'])
      await expect(
        tdb.pool.query(
          'SELECT * FROM app_llm_budget_reserve_core(NULL, $1, 1, NULL, 1000, NULL, false)',
          [route],
        ),
        route,
      ).rejects.toMatchObject({ code: '23514' });
    const ok = await tdb.pool.query(
      "SELECT * FROM app_llm_budget_reserve_core(NULL, 'probeRoute', 1, NULL, 1000, NULL, false)",
    );
    expect((ok.rows[0] as { denied: string | null } | undefined)?.denied).toBeNull();
  });

  it('a v2 hold is settled by the v1 close function into its own pot, so an old process cannot leak it (T-980 AC 3)', async () => {
    const store = createDbBudget(p1);
    const got = await store.reserve({
      ...req(null, 'rerankMatches', 40_000),
      potLimitMicros: potLimits(100).backgroundMicros, // earlier tests filled the $0.24 pot
    });
    expect(got.ok).toBe(true);
    if (!got.ok) return;
    const day = (
      await tdb.pool.query<{ d: string }>("SELECT (now() AT TIME ZONE 'UTC')::date::text AS d")
    ).rows[0]?.d;
    const spent = async () =>
      Number(
        (
          await tdb.pool.query<{ s: string }>(
            "SELECT coalesce(sum(spent_micros), 0)::text AS s FROM llm_spend_days WHERE route = 'pot_background' AND day = $1",
            [day],
          )
        ).rows[0]?.s,
      );
    const before = await spent();
    const closed = await tdb.pool.query<{ ok: boolean }>(
      'SELECT app_llm_budget_close_core(NULL, $1::uuid, 25000) AS ok',
      [got.hold.id],
    );
    expect(closed.rows[0]?.ok).toBe(true);
    expect((await spent()) - before).toBe(25_000);
  });

  it('a full background pot never refuses a draft (T-980 AC 2)', async () => {
    const store = createDbBudget(p1);
    const u = await user();
    const big = potLimits(10); // $7 people, $2.40 background
    const withPot = (r: BudgetRequest): BudgetRequest => ({
      ...r,
      potLimitMicros: potFor(big, routeShare(r.route)),
    });
    // Fill the background pot with shared holds (no user): the posting reader's money.
    let held = 0;
    for (let i = 0; i < 20; i += 1)
      if ((await store.reserve(withPot(req(null, 'extractRequirements', 500_000)))).ok) held += 1;
    expect(held).toBeGreaterThan(0);
    expect(held).toBeLessThanOrEqual(4);
    expect(await store.reserve(withPot(req(null, 'extractRequirements', 500_000)))).toMatchObject({
      ok: false,
      denied: 'pot',
    });
    // The people pot is its own: a draft is still held.
    expect((await createDbBudget(p2).reserve(withPot(req(u, 'tailorResume', 100_000)))).ok).toBe(
      true,
    );
  });

  it('reports how full the route and the pot are with the hold counted (T-980 AC 4)', async () => {
    const store = createDbBudget(p1);
    const u = await user();
    const r = await store.reserve({
      ...req(u, 'coverLetter', 1_000),
      routeLimitMicros: 10_000,
      potLimitMicros: 100_000_000,
    });
    if (!r.ok) throw new Error('expected a hold');
    expect(r.routePermille).toBeGreaterThanOrEqual(100); // 1,000 of 10,000, plus earlier spend
    expect(r.potPermille).toBeGreaterThanOrEqual(0);
  });

  it('counts the people with spend in the last seven days, and the route limit follows them (T-980 AC 3)', async () => {
    const active = createDbActiveUsers(p1);
    const before = await active.current();
    const ids: string[] = [];
    for (let i = 0; i < 1_000; i += 1) ids.push(randomUUID());
    await tdb.pool.query(
      `INSERT INTO users (id, workos_user_id, email)
       SELECT u, 'w_' || u, u || '@x.test' FROM unnest($1::uuid[]) u`,
      [ids],
    );
    await tdb.pool.query(
      `INSERT INTO llm_spend_days (user_id, day, spent_micros)
       SELECT u, (now() AT TIME ZONE 'UTC')::date - 3, 1000 FROM unnest($1::uuid[]) u`,
      [ids],
    );
    // A person with only an old day, and one with no spend, do not count.
    const old = await user();
    await tdb.pool.query(
      "INSERT INTO llm_spend_days (user_id, day, spent_micros) VALUES ($1, (now() AT TIME ZONE 'UTC')::date - 7, 1000)",
      [old],
    );
    const fresh = createDbActiveUsers(p2); // a new reader: no cached number
    const n = await fresh.current();
    expect(n).toBeGreaterThanOrEqual(before + 1_000);
    expect(n).toBeLessThan(before + 1_002);
    const limits = createRouteLimits({
      limits: DEFAULT_LIMITS,
      pots: potLimits(400),
      activeUsers: fresh,
    });
    const lim = await limits('tailorResume');
    expect(lim.routeLimitMicros).toBe(
      Math.min(
        DEFAULT_LIMITS.defaultRouteDailyMicros + n * (PER_ACTIVE_MICROS.tailorResume ?? 0),
        potLimits(400).peopleMicros,
      ),
    );
    expect(lim.routeLimitMicros).toBeGreaterThan(DEFAULT_LIMITS.defaultRouteDailyMicros);
    expect(lim.potLimitMicros).toBe(potLimits(400).peopleMicros);
  });
});
