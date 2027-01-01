/** T-828 AC 1, real Postgres: a failed check keeps its reason, a good read clears it, a probe cannot hide it. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CRAWL_FAIL_REASONS } from '@autopilot/contracts';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { type Database } from './client.js';
import { recordBoardCheck } from './discovery.js';
import { recordHealthProbe } from './registry.js';
import { withSystemTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('T-828 why a board failed', () => {
  let tdb: TestDatabase;
  let db: Database;
  let company = '';
  let n = 0;
  const sys = <T>(fn: Parameters<typeof withSystemTx<T>>[2]) =>
    withSystemTx(db, { scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);
  const board = async () => {
    n += 1;
    const r = await tdb.pool.query<{ id: string }>(
      "INSERT INTO company_boards (company_id, ats, slug) VALUES ($1, 'greenhouse', $2) RETURNING id",
      [company, `fail-${String(n)}`],
    );
    return r.rows[0]?.id as string;
  };
  const row = async (id: string) =>
    (
      await tdb.pool.query<{
        health: string;
        failure_count: number;
        fail_reason: string | null;
        failing_since: Date | null;
        read_ok_at: Date | null;
      }>(
        'SELECT health, failure_count, fail_reason, failing_since, read_ok_at FROM company_boards WHERE id = $1',
        [id],
      )
    ).rows[0];

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'worker');
    company = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO companies (name, domain) VALUES ('Reasons Inc', 'reasons.example') RETURNING id",
      )
    ).rows[0]?.id as string;
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('T-828 AC 1: a failed check stores its reason and the start of the run, and nothing else', async () => {
    const id = await board();
    await sys((tx) => recordBoardCheck(tx, id, { status: 'failed', reason: 'http_5xx' }));
    const first = await row(id);
    expect(first).toMatchObject({ health: 'failing', fail_reason: 'http_5xx', read_ok_at: null });
    await sys((tx) => recordBoardCheck(tx, id, { status: 'failed', reason: 'timeout' }));
    const second = await row(id);
    expect(second?.fail_reason).toBe('timeout');
    expect(second?.failing_since).toEqual(first?.failing_since);
  });

  it('T-828 AC 1: a check with no reason is "unexpected", and an unsupported board is "no_connector"', async () => {
    const a = await board();
    await sys((tx) => recordBoardCheck(tx, a, { status: 'failed' }));
    expect((await row(a))?.fail_reason).toBe('unexpected');
    const b = await board();
    await sys((tx) => recordBoardCheck(tx, b, { status: 'unsupported' }));
    expect((await row(b))?.fail_reason).toBe('no_connector');
    const c = await board();
    await sys((tx) => recordBoardCheck(tx, c, { status: 'gone' }));
    expect((await row(c))?.fail_reason).toBe('board_not_found');
  });

  it('T-828 AC 1: the database refuses a reason that is not on the list, such as free text', async () => {
    const id = await board();
    await expect(
      tdb.pool.query("UPDATE company_boards SET fail_reason = 'password=hunter2' WHERE id = $1", [
        id,
      ]),
    ).rejects.toThrow(/company_boards_fail_reason_ck/);
    for (const reason of CRAWL_FAIL_REASONS) {
      await tdb.pool.query('UPDATE company_boards SET fail_reason = $2 WHERE id = $1', [
        id,
        reason,
      ]);
    }
  });

  it('T-828 AC 1: a good read clears the reason and marks the board read, an unchanged one too', async () => {
    const id = await board();
    await sys((tx) => recordBoardCheck(tx, id, { status: 'failed', reason: 'tls' }));
    await sys((tx) => recordBoardCheck(tx, id, { status: 'ok', etag: null }));
    const ok = await row(id);
    expect(ok).toMatchObject({ health: 'ok', failure_count: 0, fail_reason: null });
    expect(ok?.failing_since).toBeNull();
    expect(ok?.read_ok_at).not.toBeNull();
    await sys((tx) => recordBoardCheck(tx, id, { status: 'failed', reason: 'dns' }));
    await sys((tx) => recordBoardCheck(tx, id, { status: 'not_modified' }));
    expect(await row(id)).toMatchObject({ health: 'ok', fail_reason: null });
  });

  it('T-828 AC 1: a good health probe leaves a shape_changed board failing, and never marks it read', async () => {
    const id = await board();
    await sys((tx) => recordBoardCheck(tx, id, { status: 'failed', reason: 'shape_changed' }));
    await sys((tx) => recordHealthProbe(tx, id, { kind: 'ok' }));
    const after = await row(id);
    expect(after).toMatchObject({
      health: 'failing',
      failure_count: 1,
      fail_reason: 'shape_changed',
    });
    expect(after?.read_ok_at).toBeNull();
  });

  it('T-828 AC 1: a good probe does bring back a board that failed for a reason it can see', async () => {
    const id = await board();
    await sys((tx) => recordBoardCheck(tx, id, { status: 'failed', reason: 'http_5xx' }));
    await sys((tx) => recordHealthProbe(tx, id, { kind: 'ok' }));
    expect(await row(id)).toMatchObject({ health: 'ok', failure_count: 0 });
  });
});
