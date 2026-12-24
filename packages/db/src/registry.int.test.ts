/** T-304 integration tests (real Postgres 16): seeding, idempotence, quota counts, retirement. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import {
  boardHealthCounts,
  countCompaniesAddedBy,
  recordHealthProbe,
  RETIRE_AFTER_GONE,
  upsertBoards,
  type BoardUpsert,
} from './registry.js';
import { withSystemTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
const board = (n: number, over: Partial<BoardUpsert> = {}): BoardUpsert => ({
  company: `Company ${String(n)}`,
  normalizedName: `company ${String(n)}`,
  ats: n % 2 === 0 ? 'greenhouse' : 'lever',
  slug: `company-${String(n)}`,
  discoveredVia: 'directory',
  ...over,
});

describe.skipIf(DATABASE_URL === undefined)('T-304 registry persistence', () => {
  let tdb: TestDatabase;
  let db: Database;
  const sys = <T>(fn: Parameters<typeof withSystemTx<T>>[2]) =>
    withSystemTx(db, { scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'worker');
  });
  afterAll(async () => {
    await tdb.drop();
  });
  beforeEach(async () => {
    await tdb.pool.query('DELETE FROM jobs');
    await tdb.pool.query('DELETE FROM company_boards');
    await tdb.pool.query('DELETE FROM companies');
  });

  it('seeds 9,500 boards with a health status and is idempotent (AC 1)', async () => {
    const inputs = Array.from({ length: 9500 }, (_, i) => board(i));
    let created = 0;
    for (let i = 0; i < inputs.length; i += 500) {
      created += (await sys((tx) => upsertBoards(tx, inputs.slice(i, i + 500)))).created;
    }
    expect(created).toBe(9500);
    expect(await sys((tx) => boardHealthCounts(tx))).toEqual({ unknown: 9500 });
    const again = await sys((tx) => upsertBoards(tx, inputs.slice(0, 500)));
    expect(again).toEqual({ created: 0, existing: 500 });
    const n = await tdb.pool.query(
      'SELECT count(*)::int AS n FROM company_boards WHERE health IS NULL',
    );
    expect(n.rows[0]).toEqual({ n: 0 });
  }, 120_000);

  it('reuses a company for several boards and dedupes inside one batch', async () => {
    const r = await sys((tx) =>
      upsertBoards(tx, [
        board(1, { ats: 'greenhouse', slug: 'acme' }),
        board(1, { ats: 'lever', slug: 'acme' }),
        board(1, { ats: 'lever', slug: 'acme' }),
      ]),
    );
    expect(r.created).toBe(2);
    const c = await tdb.pool.query('SELECT count(*)::int AS n FROM companies');
    expect(c.rows[0]).toEqual({ n: 1 });
  });

  it('counts companies a user added', async () => {
    const uid = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO users (workos_user_id, email) VALUES ('wk_t304', 't304@example.com') RETURNING id",
      )
    ).rows[0]?.id as string;
    await sys((tx) =>
      upsertBoards(tx, [board(1, { addedByUserId: uid, discoveredVia: 'user' }), board(2)]),
    );
    expect(await sys((tx) => countCompaniesAddedBy(tx, uid))).toBe(1);
  });

  it('retires a board after repeated 404s and revives it when it answers again', async () => {
    await sys((tx) => upsertBoards(tx, [board(1)]));
    const id = (await tdb.pool.query<{ id: string }>('SELECT id FROM company_boards')).rows[0]
      ?.id as string;
    for (let i = 0; i < RETIRE_AFTER_GONE - 1; i++)
      await sys((tx) => recordHealthProbe(tx, id, { kind: 'gone' }));
    const before = await tdb.pool.query(
      'SELECT health, retired_at FROM company_boards WHERE id = $1',
      [id],
    );
    expect(before.rows[0]).toMatchObject({ health: 'gone', retired_at: null });
    await sys((tx) => recordHealthProbe(tx, id, { kind: 'gone' }));
    const after = await tdb.pool.query('SELECT retired_at FROM company_boards WHERE id = $1', [id]);
    expect((after.rows[0] as { retired_at: Date | null }).retired_at).not.toBeNull();
    await sys((tx) => recordHealthProbe(tx, id, { kind: 'ok', etag: '"x"' }));
    const back = await tdb.pool.query(
      'SELECT health, retired_at, etag, failure_count FROM company_boards WHERE id = $1',
      [id],
    );
    expect(back.rows[0]).toMatchObject({
      health: 'ok',
      retired_at: null,
      etag: '"x"',
      failure_count: 0,
    });
  });

  it('transient errors degrade a board but do not retire it quickly', async () => {
    await sys((tx) => upsertBoards(tx, [board(1)]));
    const id = (await tdb.pool.query<{ id: string }>('SELECT id FROM company_boards')).rows[0]
      ?.id as string;
    for (let i = 0; i < 5; i++) await sys((tx) => recordHealthProbe(tx, id, { kind: 'error' }));
    const r = await tdb.pool.query('SELECT health, retired_at FROM company_boards WHERE id = $1', [
      id,
    ]);
    expect(r.rows[0]).toMatchObject({ health: 'degraded', retired_at: null });
  });
});
