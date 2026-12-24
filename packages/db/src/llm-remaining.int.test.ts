/** llm_budget_remaining (T-713 part 4, migration 0074). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import {
  releaseBudget,
  reserveSharedBudget,
  routeBudgetRemaining,
  settleBudget,
} from './llm-budget.js';
import { withSystemTx } from './tx.js';
import {
  asRole,
  createTestDatabase,
  sqlState,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
describe.skipIf(DATABASE_URL === undefined)('T-713 llm_budget_remaining', () => {
  let tdb: TestDatabase;
  let db: Database;
  const shared = { scope: 'llm_ledger_shared' as const, reason: 'test', trace: testTraceOrigin() };
  const remaining = (route: string, limit: number) =>
    withSystemTx(db, shared, (tx) => routeBudgetRemaining(tx, { route, routeLimitMicros: limit }));
  const hold = (route: string, worst: number, limit = 1_000_000) =>
    withSystemTx(db, shared, (tx) =>
      reserveSharedBudget(tx, { route, worstMicros: worst, routeLimitMicros: limit }),
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'worker');
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('is the whole limit with no spend, less open holds and settled spend, never below zero', async () => {
    expect(await remaining('freshRoute', 1_000_000)).toBe(1_000_000);
    const h = await hold('freshRoute', 300_000);
    if (!h.ok) throw new Error('expected a hold');
    expect(await remaining('freshRoute', 1_000_000)).toBe(700_000);
    await withSystemTx(db, shared, (tx) =>
      settleBudget(tx, { reservationId: h.reservationId, actualMicros: 100_000, shared: true }),
    );
    expect(await remaining('freshRoute', 1_000_000)).toBe(900_000);
    const h2 = await hold('freshRoute', 500_000);
    if (!h2.ok) throw new Error('expected a hold');
    await withSystemTx(db, shared, (tx) =>
      releaseBudget(tx, { reservationId: h2.reservationId, shared: true }),
    );
    expect(await remaining('freshRoute', 1_000_000)).toBe(900_000);
    expect(await remaining('freshRoute', 50_000)).toBe(0);
  });

  it('does not count an expired hold, and does not change the budget when read', async () => {
    const h = await hold('expRoute', 400_000);
    if (!h.ok) throw new Error('expected a hold');
    await tdb.pool.query(
      "UPDATE llm_reservations SET expires_at = now() - interval '1 second' WHERE id = $1",
      [h.reservationId],
    );
    expect(await remaining('expRoute', 1_000_000)).toBe(1_000_000);
    const rows = await tdb.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM llm_reservations WHERE route = 'expRoute'",
    );
    expect(rows.rows[0]?.n).toBe(1);
  });

  it('needs scope llm_ledger_shared and no user, for the worker only, and clamps its arguments', async () => {
    const call = "SELECT llm_budget_remaining('r', 100)";
    await asRole(tdb.pool, 'autopilot_app', null, async (c) => {
      await c.query("SELECT set_config('app.system_scope', 'llm_ledger_shared', true)");
      expect(await sqlState(c, call)).toBe('42501');
    });
    await asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
      await c.query("SELECT set_config('app.system_scope', 'matching', true)");
      expect(await sqlState(c, call)).toBe('42501');
    });
    await expect(remaining('bad route;', 100)).rejects.toThrow();
    await expect(remaining('r', 1_000_000_001)).rejects.toThrow();
  });
});
