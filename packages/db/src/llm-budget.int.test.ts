/** Atomic model budgets and the shared response cache (T-712, migration 0049). */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import {
  getSharedCacheEntry,
  putSharedCacheEntry,
  releaseBudget,
  reserveSharedBudget,
  reserveUserBudget,
  settleBudget,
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
describe.skipIf(DATABASE_URL === undefined)('T-712 llm budgets', () => {
  let tdb: TestDatabase;
  let db: Database;
  // System scopes run on the worker login: the app login cannot SET ROLE autopilot_worker.
  let wdb: Database;
  const alice = randomUUID();
  const bob = randomUUID();
  const shared = { scope: 'llm_ledger_shared' as const, reason: 'test', trace: testTraceOrigin() };

  const reserve = (user: string, route: string, worst: number, userLimit = 1_000_000) =>
    withUserTx(db, user, (tx) =>
      reserveUserBudget(tx, {
        route,
        worstMicros: worst,
        userLimitMicros: userLimit,
        routeLimitMicros: 1_000_000,
      }),
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    wdb = await loginDatabase(tdb, 'worker');
    for (const [id, n] of [
      [alice, 'a'],
      [bob, 'b'],
    ] as const)
      await tdb.pool.query(
        "INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3 || '@x.test')",
        [id, `wos_${n}`, n],
      );
  });
  afterAll(async () => {
    await tdb.drop();
  });
  const newUser = async (): Promise<string> => {
    const id = randomUUID();
    await tdb.pool.query(
      "INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $2 || '@x.test')",
      [id, `wos_${id}`],
    );
    return id;
  };

  it('admits at most what fits when 50 calls reserve at once (AC 1)', async () => {
    const results = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        reserve(i % 2 === 0 ? alice : bob, 'concurrencyRoute', 100_000, 1_000_000),
      ),
    );
    // Route limit 1_000_000 holds 10 calls of 100_000; the user limits (1_000_000 each) hold more.
    expect(results.filter((r) => r.ok)).toHaveLength(10);
    expect(results.filter((r) => !r.ok && r.denied === 'route')).toHaveLength(40);
  });

  it('settles real cost into the day, releases free the hold, and both are idempotent', async () => {
    const alice = await newUser();
    const r1 = await reserve(alice, 'settleRoute', 600_000, 5_000_000);
    if (!r1.ok) throw new Error('expected a reservation');
    expect(await reserve(alice, 'settleRoute', 600_000, 5_000_000)).toEqual({
      ok: false,
      denied: 'route',
    });
    await withUserTx(db, alice, (tx) =>
      settleBudget(tx, { reservationId: r1.reservationId, actualMicros: 200_000, shared: false }),
    );
    await withUserTx(db, alice, (tx) =>
      settleBudget(tx, { reservationId: r1.reservationId, actualMicros: 200_000, shared: false }),
    );
    // 200_000 spent: another 600_000 fits, a further 300_000 does not.
    const r2 = await reserve(alice, 'settleRoute', 600_000, 5_000_000);
    if (!r2.ok) throw new Error('expected a reservation');
    expect((await reserve(alice, 'settleRoute', 300_000, 5_000_000)).ok).toBe(false);
    await withUserTx(db, alice, (tx) =>
      releaseBudget(tx, { reservationId: r2.reservationId, shared: false }),
    );
    await withUserTx(db, alice, (tx) =>
      releaseBudget(tx, { reservationId: r2.reservationId, shared: false }),
    );
    expect((await reserve(alice, 'settleRoute', 300_000, 5_000_000)).ok).toBe(true);
    // Closed one way, it cannot be closed the other way.
    await expect(
      withUserTx(db, alice, (tx) =>
        settleBudget(tx, { reservationId: r2.reservationId, actualMicros: 1, shared: false }),
      ),
    ).rejects.toThrow('no open reservation');
  });

  it("enforces the user's daily limit across routes", async () => {
    const bob = await newUser();
    const u = await reserve(bob, 'userA', 400_000, 500_000);
    expect(u.ok).toBe(true);
    expect(await reserve(bob, 'userB', 200_000, 500_000)).toEqual({ ok: false, denied: 'user' });
  });

  it("never lets one user close another user's reservation", async () => {
    const r = await reserve(alice, 'ownerRoute', 1000);
    if (!r.ok) throw new Error('expected a reservation');
    await expect(
      withUserTx(db, bob, (tx) =>
        settleBudget(tx, { reservationId: r.reservationId, actualMicros: 1, shared: false }),
      ),
    ).rejects.toThrow('no open reservation');
    await expect(
      withSystemTx(wdb, shared, (tx) =>
        releaseBudget(tx, { reservationId: r.reservationId, shared: true }),
      ),
    ).rejects.toThrow('no open reservation');
  });

  it('stops counting an expired open reservation', async () => {
    const alice = await newUser();
    const r = await reserve(alice, 'expiryRoute', 900_000);
    if (!r.ok) throw new Error('expected a reservation');
    expect((await reserve(alice, 'expiryRoute', 200_000)).ok).toBe(false);
    await tdb.pool.query(
      "UPDATE llm_reservations SET expires_at = now() - interval '1 second' WHERE id = $1",
      [r.reservationId],
    );
    expect((await reserve(alice, 'expiryRoute', 200_000)).ok).toBe(true);
  });

  it('clamps amounts and route names inside the function', async () => {
    await expect(reserve(alice, 'clampRoute', 20_000_001)).rejects.toThrow();
    await expect(reserve(alice, 'clampRoute', 1, 10_000_001)).rejects.toThrow();
    await expect(reserve(alice, 'bad route;', 1)).rejects.toThrow();
  });

  it('reserves shared calls only under llm_ledger_shared with no user, as the worker', async () => {
    const r = await withSystemTx(wdb, shared, (tx) =>
      reserveSharedBudget(tx, { route: 'sharedRoute', worstMicros: 1000, routeLimitMicros: 5000 }),
    );
    if (!r.ok) throw new Error('expected a reservation');
    await withSystemTx(wdb, shared, (tx) =>
      settleBudget(tx, { reservationId: r.reservationId, actualMicros: 500, shared: true }),
    );
    const call = "SELECT * FROM llm_budget_reserve_shared('sharedRoute', 1, 5000)";
    await asRole(tdb.pool, 'autopilot_app', null, async (c) => {
      await c.query("SELECT set_config('app.system_scope', 'llm_ledger_shared', true)");
      expect(await sqlState(c, call)).toBe('42501');
    });
    await asRole(tdb.pool, 'autopilot_worker', alice, async (c) => {
      await c.query("SELECT set_config('app.system_scope', 'llm_ledger_shared', true)");
      expect(await sqlState(c, call)).toBe('42501');
    });
    await asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
      await c.query("SELECT set_config('app.system_scope', 'audit_auth_anon', true)");
      expect(await sqlState(c, call)).toBe('42501');
    });
    // A user call outside a user transaction is refused too.
    await asRole(tdb.pool, 'autopilot_app', null, async (c) => {
      expect(await sqlState(c, "SELECT * FROM llm_budget_reserve('r', 1, 10, 10)")).toBe('42501');
    });
  });

  it('gives the app and worker roles no direct access to the budget tables', async () => {
    for (const role of ['autopilot_app', 'autopilot_worker', 'autopilot_analytics'] as const)
      await asRole(tdb.pool, role, alice, async (c) => {
        await c.query("SELECT set_config('app.llm_budget', 'on', true)");
        for (const t of ['llm_spend_days', 'llm_reservations']) {
          expect(await sqlState(c, `SELECT 1 FROM ${t}`)).toBe('42501');
          expect(await sqlState(c, `DELETE FROM ${t}`)).toBe('42501');
        }
        expect(
          await sqlState(c, 'SELECT * FROM app_llm_budget_reserve_core(NULL, $1, 1, 1, 1)', ['r']),
        ).toBe('42501');
      });
  });

  it('stores only shared keys in the shared cache and drops expired entries', async () => {
    const key = `shared:${'a'.repeat(24)}`;
    await withSystemTx(wdb, shared, (tx) =>
      putSharedCacheEntry(tx, { key, route: 'enrich', value: { a: 1 }, ttlSeconds: 60 }),
    );
    // Another process (here: an app transaction) reads the same entry.
    expect(await withUserTx(db, bob, (tx) => getSharedCacheEntry(tx, key))).toEqual({ a: 1 });
    await expect(
      withUserTx(db, bob, (tx) =>
        putSharedCacheEntry(tx, {
          key: `user:${bob}:${'b'.repeat(24)}`,
          route: 'enrich',
          value: {},
          ttlSeconds: 60,
        }),
      ),
    ).rejects.toThrow('only shared');
    await asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
      expect(
        await sqlState(
          c,
          "INSERT INTO llm_response_cache (cache_key, route, value, expires_at) VALUES ('user:x', 'r', '{}', now())",
        ),
      ).not.toBeNull();
    });
    await tdb.pool.query(
      "UPDATE llm_response_cache SET expires_at = now() - interval '1 second' WHERE cache_key = $1",
      [key],
    );
    expect(await withUserTx(db, bob, (tx) => getSharedCacheEntry(tx, key))).toBeUndefined();
  });
});
