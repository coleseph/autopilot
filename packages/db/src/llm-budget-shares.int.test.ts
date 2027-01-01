/**
 * T-980 part 1 on real Postgres: two shares per user, pots that cannot borrow, holds closed against
 * the counters they were taken from, and the v1 functions still working next to the v2 ones.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import {
  releaseBudget,
  reserveSharedBudget,
  reserveUserBudget,
  settleBudget,
  type BudgetShare,
} from './llm-budget.js';
import { withSystemTx, withUserTx } from './tx.js';
import {
  asRole,
  createTestDatabase,
  sqlState,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';
import { testTraceOrigin } from '@autopilot/contracts/testing';

describe.skipIf(DATABASE_URL === undefined)('T-980 budget shares', () => {
  let tdb: TestDatabase;
  let db: Database;
  let wdb: Database;
  const shared = { scope: 'llm_ledger_shared' as const, reason: 'test', trace: testTraceOrigin() };
  let n = 0;
  const route = (p: string) => `${p}${(n += 1)}x`;

  const newUser = async (): Promise<string> => {
    const id = randomUUID();
    await tdb.pool.query(
      "INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $2 || '@x.test')",
      [id, `wos_${id}`],
    );
    return id;
  };
  const hold = (
    user: string,
    r: string,
    worst: number,
    share: BudgetShare,
    o: { user?: number; route?: number; pot?: number | null } = {},
  ) =>
    withUserTx(db, user, (tx) =>
      reserveUserBudget(tx, {
        route: r,
        worstMicros: worst,
        userLimitMicros: o.user ?? 1_000_000,
        routeLimitMicros: o.route ?? 100_000_000,
        shareOptions: { share, potLimitMicros: o.pot === undefined ? null : o.pot },
      }),
    );
  const settle = (user: string, id: string, actual: number) =>
    withUserTx(db, user, (tx) =>
      settleBudget(tx, { reservationId: id, actualMicros: actual, shared: false }),
    );
  const day = async (user: string) =>
    (
      await tdb.pool.query<{ spent: string; background: string }>(
        `SELECT spent_micros AS spent, background_micros AS background FROM llm_spend_days
          WHERE user_id = $1 AND route IS NULL`,
        [user],
      )
    ).rows[0];
  const pot = async (name: 'people' | 'background') =>
    Number(
      (
        await tdb.pool.query<{ s: string }>(
          `SELECT coalesce(sum(spent_micros), 0) AS s FROM llm_spend_days
            WHERE route = $1 AND user_id IS NULL`,
          [`pot_${name}`],
        )
      ).rows[0]?.s ?? 0,
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    wdb = await loginDatabase(tdb, 'worker');
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('keeps the two shares apart: a used-up background share never refuses a draft (T-980 AC 2)', async () => {
    const u = await newUser();
    const bg = await hold(u, route('bg'), 400_000, 'background', { user: 500_000 });
    if (!bg.ok) throw new Error('expected a hold');
    await settle(u, bg.reservationId, 400_000);
    // The background share ($0.50) cannot take another $0.20 ...
    expect(await hold(u, route('bg'), 200_000, 'background', { user: 500_000 })).toEqual({
      ok: false,
      denied: 'user',
    });
    // ... and the people share is untouched: a draft is still held and settled.
    const draft = await hold(u, route('draft'), 700_000, 'people', { user: 800_000 });
    if (!draft.ok) throw new Error('a draft must not be refused by background spend');
    await settle(u, draft.reservationId, 650_000);
    expect(await day(u)).toEqual({ spent: '650000', background: '400000' });
    // And the other way round: a used-up people share leaves the background share alone.
    expect((await hold(u, route('draft'), 200_000, 'people', { user: 800_000 })).ok).toBe(false);
    expect((await hold(u, route('bg'), 100_000, 'background', { user: 500_000 })).ok).toBe(true);
  });

  it('counts open holds per share', async () => {
    const u = await newUser();
    expect((await hold(u, route('a'), 300_000, 'people', { user: 400_000 })).ok).toBe(true);
    expect((await hold(u, route('b'), 300_000, 'background', { user: 400_000 })).ok).toBe(true);
    expect((await hold(u, route('c'), 200_000, 'people', { user: 400_000 })).ok).toBe(false);
  });

  it('a pot never takes from the other pot, and its spend is settled to it (T-980 AC 2)', async () => {
    const u = await newUser();
    const a = await hold(u, route('p'), 300_000, 'background', { pot: 500_000 });
    if (!a.ok) throw new Error('expected a hold');
    expect(a.potPermille).toBe(600);
    await settle(u, a.reservationId, 250_000);
    expect(await pot('background')).toBeGreaterThanOrEqual(250_000);
    const before = await pot('people');
    // The background pot has $0.25 left and a hold of $0.30 does not fit ...
    expect(await hold(u, route('p'), 300_000, 'background', { pot: 500_000 })).toEqual({
      ok: false,
      denied: 'pot',
    });
    // ... while the people pot, with its own limit, still takes a draft.
    const d = await hold(u, route('d'), 300_000, 'people', { pot: 500_000 });
    expect(d.ok).toBe(true);
    if (d.ok) await settle(u, d.reservationId, 100_000);
    expect(await pot('people')).toBe(before + 100_000);
  });

  it('closes a hold against the counters it was taken from, in either direction (T-980 AC 5)', async () => {
    const u = await newUser();
    // A v1 hold (an older process) counts as people with no pot.
    const old = await withUserTx(db, u, (tx) =>
      reserveUserBudget(tx, {
        route: route('old'),
        worstMicros: 100_000,
        userLimitMicros: 1_000_000,
        routeLimitMicros: 100_000_000,
      }),
    );
    if (!old.ok) throw new Error('expected a hold');
    const row = await tdb.pool.query('SELECT share, pot FROM llm_reservations WHERE id = $1', [
      old.reservationId,
    ]);
    expect(row.rows[0]).toEqual({ share: 'people', pot: null });
    const before = { people: await pot('people'), background: await pot('background') };
    await settle(u, old.reservationId, 90_000);
    expect(await day(u)).toEqual({ spent: '90000', background: '0' });
    expect(await pot('people')).toBe(before.people);
    // A v2 background hold settled by the same call path lands on the background counters.
    const bg = await hold(u, route('bg'), 100_000, 'background', { pot: 5_000_000 });
    if (!bg.ok) throw new Error('expected a hold');
    await settle(u, bg.reservationId, 60_000);
    expect(await day(u)).toEqual({ spent: '90000', background: '60000' });
    expect(await pot('background')).toBe(before.background + 60_000);
    // A released hold spends nothing.
    const rel = await hold(u, route('bg'), 100_000, 'background', { pot: 5_000_000 });
    if (!rel.ok) throw new Error('expected a hold');
    await withUserTx(db, u, (tx) =>
      releaseBudget(tx, { reservationId: rel.reservationId, shared: false }),
    );
    expect((await day(u))?.background).toBe('60000');
  });

  it('holds one user, one route and one pot to their limits with 50 calls at once, half through the v1 functions (T-980 AC 5)', async () => {
    const u = await newUser();
    const r = route('mix');
    const results = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        i % 2 === 0
          ? hold(u, r, 100_000, 'people', { user: 1_000_000, route: 100_000_000, pot: 100_000_000 })
          : withUserTx(db, u, (tx) =>
              reserveUserBudget(tx, {
                route: r,
                worstMicros: 100_000,
                userLimitMicros: 1_000_000,
                routeLimitMicros: 100_000_000,
              }),
            ),
      ),
    );
    // The user's people share holds exactly ten calls of $0.10, whichever function took them.
    expect(results.filter((x) => x.ok)).toHaveLength(10);
    expect(results.filter((x) => !x.ok && x.denied === 'user')).toHaveLength(40);
    // The route limit is the tight one for another set.
    const r2 = route('mix');
    const u2 = await newUser();
    const set = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        hold(i % 2 === 0 ? u : u2, r2, 100_000, 'background', {
          user: 10_000_000,
          route: 1_000_000,
          pot: 100_000_000,
        }),
      ),
    );
    expect(set.filter((x) => x.ok)).toHaveLength(10);
  });

  it('the pot limit holds with 50 calls at once', async () => {
    const users = await Promise.all([newUser(), newUser(), newUser()]);
    const results = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        hold(users[i % 3] as string, route('pc'), 100_000, 'background', {
          user: 10_000_000,
          route: 100_000_000,
          pot: 3_000_000,
        }),
      ),
    );
    // Other tests spent from the same pot rows, so check the bound, not an exact count.
    const spentOrHeld = results.filter((x) => x.ok).length * 100_000;
    expect(spentOrHeld).toBeLessThanOrEqual(3_000_000);
    expect(results.filter((x) => !x.ok && x.denied === 'pot').length).toBeGreaterThan(0);
  });

  it('shared holds spend the background pot, as a call and as a batch', async () => {
    const r = route('sh');
    const call = await withSystemTx(wdb, shared, (tx) =>
      reserveSharedBudget(tx, {
        route: r,
        worstMicros: 100_000,
        routeLimitMicros: 10_000_000,
        potLimitMicros: 1_000_000_000,
      }),
    );
    if (!call.ok) throw new Error('expected a hold');
    const rows = await tdb.pool.query(
      'SELECT share, pot, batch FROM llm_reservations WHERE id = $1',
      [call.reservationId],
    );
    expect(rows.rows[0]).toEqual({ share: 'background', pot: 'background', batch: false });
    const batch = await withSystemTx(wdb, shared, (tx) =>
      reserveSharedBudget(tx, {
        route: r,
        worstMicros: 100_000,
        routeLimitMicros: 10_000_000,
        potLimitMicros: null,
        batchHoldSeconds: 90_000,
      }),
    );
    if (!batch.ok) throw new Error('expected a batch hold');
    const b = await tdb.pool.query('SELECT share, pot, batch FROM llm_reservations WHERE id = $1', [
      batch.reservationId,
    ]);
    expect(b.rows[0]).toEqual({ share: 'background', pot: null, batch: true });
    await withSystemTx(wdb, shared, (tx) =>
      settleBudget(tx, { reservationId: call.reservationId, actualMicros: 50_000, shared: true }),
    );
  });

  it('refuses the reserved pot names as a route, a bad share, and out-of-range limits', async () => {
    const u = await newUser();
    await expect(hold(u, 'pot_people', 1, 'people')).rejects.toThrow();
    await expect(hold(u, 'pot_background', 1, 'background')).rejects.toThrow();
    await expect(hold(u, route('x'), 1, 'people', { pot: 1_000_000_001 })).rejects.toThrow();
    await asRole(tdb.pool, 'autopilot_app', u, async (c) => {
      expect(
        await sqlState(c, "SELECT * FROM llm_budget_reserve_v2('r1', 1, 10, 10, 'friends', NULL)"),
      ).toBe('23514');
    });
  });

  it('answers the v2 functions to the right roles and scopes only', async () => {
    const u = await newUser();
    const shared2 =
      "SELECT * FROM llm_budget_reserve_shared_v2('sharedRoute', 1, 5000, NULL, NULL)";
    await asRole(tdb.pool, 'autopilot_app', null, async (c) => {
      await c.query("SELECT set_config('app.system_scope', 'llm_ledger_shared', true)");
      expect(await sqlState(c, shared2)).toBe('42501');
      expect(
        await sqlState(c, "SELECT * FROM llm_budget_reserve_v2('r', 1, 10, 10, 'people', NULL)"),
      ).toBe('42501');
    });
    await asRole(tdb.pool, 'autopilot_worker', u, async (c) => {
      await c.query("SELECT set_config('app.system_scope', 'llm_ledger_shared', true)");
      expect(await sqlState(c, shared2)).toBe('42501');
    });
    await asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
      await c.query("SELECT set_config('app.system_scope', 'audit_auth_anon', true)");
      expect(await sqlState(c, shared2)).toBe('42501');
    });
    // The core is nobody's to call.
    await asRole(tdb.pool, 'autopilot_worker', u, async (c) => {
      expect(
        await sqlState(
          c,
          "SELECT * FROM app_llm_budget_reserve_core_v2(NULL, 'r', 1, 1, 1, 'people', NULL, NULL, false)",
        ),
      ).toBe('42501');
    });
  });
});
