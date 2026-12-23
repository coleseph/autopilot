/** Batch holds and the llm_batches table (T-713 part 3, migration 0069). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from './client.js';
import {
  listOpenBatches,
  markBatch,
  recordBatch,
  releaseBudget,
  reserveBatchBudget,
  reserveSharedBudget,
  settleBudget,
} from './llm-budget.js';
import { withSystemTx } from './tx.js';
import {
  asRole,
  createTestDatabase,
  sqlState,
  DATABASE_URL,
  type TestDatabase,
} from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('T-713 batch holds and llm_batches', () => {
  let tdb: TestDatabase;
  let db: Database;
  const shared = { scope: 'llm_ledger_shared' as const, reason: 'test', traceId: 'trace-713b' };
  const batch = { scope: 'llm_batch_run' as const, reason: 'test', traceId: 'trace-713b' };

  const hold = (route: string, worst: number, seconds = 25 * 3600, limit = 100_000_000) =>
    withSystemTx(db, shared, (tx) =>
      reserveBatchBudget(tx, {
        route,
        worstMicros: worst,
        routeLimitMicros: limit,
        holdSeconds: seconds,
      }),
    );
  const expiresIn = async (id: string): Promise<number> =>
    Number(
      (
        await tdb.pool.query<{ s: string }>(
          'SELECT extract(epoch FROM expires_at - now()) AS s FROM llm_reservations WHERE id = $1',
          [id],
        )
      ).rows[0]?.s,
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = createDatabase(tdb.pool);
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('holds for the asked time, clamps it to 26 h, and marks the hold a batch hold', async () => {
    const a = await hold('clampBatch', 1000, 25 * 3600);
    const b = await hold('clampBatch2', 1000, 90 * 24 * 3600);
    if (!a.ok || !b.ok) throw new Error('expected holds');
    expect(Math.abs((await expiresIn(a.reservationId)) - 25 * 3600)).toBeLessThan(60);
    expect(Math.abs((await expiresIn(b.reservationId)) - 26 * 3600)).toBeLessThan(60);
    const rows = await tdb.pool.query<{ batch: boolean }>(
      'SELECT batch FROM llm_reservations WHERE id = ANY($1)',
      [[a.reservationId, b.reservationId]],
    );
    expect(rows.rows.every((r) => r.batch)).toBe(true);
  });

  it('keeps a fixed 15 minutes for the 3-argument shared reserve and is not a batch hold', async () => {
    const r = await withSystemTx(db, shared, (tx) =>
      reserveSharedBudget(tx, { route: 'syncRoute', worstMicros: 1000, routeLimitMicros: 5000 }),
    );
    if (!r.ok) throw new Error('expected a reservation');
    expect(Math.abs((await expiresIn(r.reservationId)) - 900)).toBeLessThan(60);
    const row = await tdb.pool.query<{ batch: boolean }>(
      'SELECT batch FROM llm_reservations WHERE id = $1',
      [r.reservationId],
    );
    expect(row.rows[0]?.batch).toBe(false);
  });

  it('refuses a third open batch hold on a route, and frees a slot when one closes', async () => {
    const first = await hold('capRoute', 1000);
    const second = await hold('capRoute', 1000);
    if (!first.ok || !second.ok) throw new Error('expected two holds');
    expect(await hold('capRoute', 1000)).toEqual({ ok: false, denied: 'batches' });
    expect((await hold('otherCapRoute', 1000)).ok).toBe(true);
    await withSystemTx(db, shared, (tx) =>
      releaseBudget(tx, { reservationId: first.reservationId, shared: true }),
    );
    expect((await hold('capRoute', 1000)).ok).toBe(true);
  });

  it('counts a batch hold against the route day, and a bigger hold than 50 dollars is refused', async () => {
    expect((await hold('bigBatch', 40_000_000)).ok).toBe(true);
    expect(await hold('bigBatch', 20_000_000, 3600, 50_000_000)).toEqual({
      ok: false,
      denied: 'route',
    });
    await expect(hold('bigBatch2', 50_000_001)).rejects.toThrow();
  });

  it('settles a batch hold after it has expired, once, at the real cost', async () => {
    const h = await hold('lateRoute', 5_000_000);
    if (!h.ok) throw new Error('expected a hold');
    await tdb.pool.query(
      "UPDATE llm_reservations SET expires_at = now() - interval '1 hour' WHERE id = $1",
      [h.reservationId],
    );
    await withSystemTx(db, shared, (tx) =>
      settleBudget(tx, { reservationId: h.reservationId, actualMicros: 3_000_000, shared: true }),
    );
    // Idempotent: the same close again succeeds, and spend is not added twice.
    await withSystemTx(db, shared, (tx) =>
      settleBudget(tx, { reservationId: h.reservationId, actualMicros: 3_000_000, shared: true }),
    );
    const spent = await tdb.pool.query<{ spent_micros: string }>(
      "SELECT spent_micros FROM llm_spend_days WHERE route = 'lateRoute' AND user_id IS NULL",
    );
    expect(Number(spent.rows[0]?.spent_micros)).toBe(3_000_000);
  });

  it('records, lists and ends a batch under scope llm_batch_run', async () => {
    const h = await hold('recordRoute', 1000);
    if (!h.ok) throw new Error('expected a hold');
    const id = await withSystemTx(db, batch, (tx) =>
      recordBatch(tx, {
        route: 'recordRoute',
        providerBatchId: 'msgbatch_01ABC',
        itemKeys: ['j1', 'j2'],
        reservationId: h.reservationId,
      }),
    );
    const open = await withSystemTx(db, batch, (tx) => listOpenBatches(tx, 'recordRoute'));
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({
      id,
      providerBatchId: 'msgbatch_01ABC',
      itemKeys: ['j1', 'j2'],
      reservationId: h.reservationId,
    });
    expect(await withSystemTx(db, batch, (tx) => markBatch(tx, id, 'collected'))).toBe(true);
    expect(await withSystemTx(db, batch, (tx) => markBatch(tx, id, 'collected'))).toBe(true);
    expect(await withSystemTx(db, batch, (tx) => markBatch(tx, id, 'expired'))).toBe(false);
    expect(await withSystemTx(db, batch, (tx) => listOpenBatches(tx, 'recordRoute'))).toHaveLength(
      0,
    );
  });

  it('rejects a batch record without an open batch hold of the same route', async () => {
    const h = await hold('mismatchRoute', 1000);
    if (!h.ok) throw new Error('expected a hold');
    await expect(
      withSystemTx(db, batch, (tx) =>
        recordBatch(tx, {
          route: 'otherRoute',
          providerBatchId: 'msgbatch_02',
          itemKeys: ['j1'],
          reservationId: h.reservationId,
        }),
      ),
    ).rejects.toThrow();
    const sync = await withSystemTx(db, shared, (tx) =>
      reserveSharedBudget(tx, { route: 'otherRoute', worstMicros: 1, routeLimitMicros: 1000 }),
    );
    if (!sync.ok) throw new Error('expected a reservation');
    await expect(
      withSystemTx(db, batch, (tx) =>
        recordBatch(tx, {
          route: 'otherRoute',
          providerBatchId: 'msgbatch_03',
          itemKeys: ['j1'],
          reservationId: sync.reservationId,
        }),
      ),
    ).rejects.toThrow();
    await expect(
      withSystemTx(db, batch, (tx) =>
        recordBatch(tx, {
          route: 'mismatchRoute',
          providerBatchId: 'msgbatch_04',
          itemKeys: Array.from({ length: 2001 }, (_, i) => `j${String(i)}`),
          reservationId: h.reservationId,
        }),
      ),
    ).rejects.toThrow();
  });

  it('allows the batch functions only under their scope, to the worker only, and no table access', async () => {
    const calls = [
      "SELECT * FROM llm_batch_open('r')",
      "SELECT llm_batch_mark(gen_random_uuid(), 'failed')",
      "SELECT * FROM llm_budget_reserve_shared('r', 1, 10, 3600)",
    ];
    for (const call of calls) {
      await asRole(tdb.pool, 'autopilot_app', null, async (c) => {
        expect(await sqlState(c, call)).toBe('42501');
      });
      await asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
        await c.query("SELECT set_config('app.system_scope', 'matching', true)");
        expect(await sqlState(c, call)).toBe('42501');
      });
    }
    await asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
      await c.query("SELECT set_config('app.system_scope', 'llm_batch_run', true)");
      expect(
        await sqlState(c, 'SELECT * FROM llm_budget_reserve_shared($1, 1, 10, 3600)', ['r']),
      ).toBe('42501');
      expect(await sqlState(c, "SELECT llm_batch_mark(gen_random_uuid(), 'open')")).toBe('23514');
      await c.query("SELECT set_config('app.llm_budget', 'on', true)");
      // The worker may only read and delete rows past retention, under scope retention_purge.
      expect((await c.query('SELECT 1 FROM llm_batches')).rowCount).toBe(0);
      expect((await c.query('DELETE FROM llm_batches')).rowCount).toBe(0);
    });
    await asRole(tdb.pool, 'autopilot_app', null, async (c) => {
      expect(await sqlState(c, 'SELECT 1 FROM llm_batches')).toBe('42501');
    });
  });
});
