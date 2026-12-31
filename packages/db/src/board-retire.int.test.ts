/** T-829, real Postgres: when a board that answers 404 is retired, what closes, and what never does. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { settleRetirement } from './board-retire.js';
import { type Database } from './client.js';
import { recordBoardCheck } from './discovery.js';
import { claimBoardsForHealthProbe, recordHealthProbe, RETIRE_AFTER_ERRORS } from './registry.js';
import { withSystemTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('T-829 a board that is gone', () => {
  let tdb: TestDatabase;
  let db: Database;
  let company = '';
  const sys = <T>(fn: Parameters<typeof withSystemTx<T>>[2]) =>
    withSystemTx(db, { scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);
  const one = async (sql: string, args: unknown[] = []) =>
    (await tdb.pool.query<{ id: string }>(sql, args)).rows[0]?.id as string;
  const board = (ats: string, slug: string) =>
    one(
      "INSERT INTO company_boards (company_id, ats, slug, confirmed_via) VALUES ($1, $2, $3, 'import') RETURNING id",
      [company, ats, slug],
    );
  const job = (boardId: string, dup: string | null = null) =>
    one(
      `INSERT INTO jobs (title, company_id, board_id, terms_flags, duplicate_of, description_text)
       VALUES ('Engineer', $1, $2, $3::jsonb, $4, 'text') RETURNING id`,
      [company, boardId, JSON.stringify(TEST_TERMS_FLAGS), dup],
    );
  const state = async (id: string) =>
    (
      await tdb.pool.query<{
        retired_at: Date | null;
        retired_reason: string | null;
        gone_count: number;
      }>('SELECT retired_at, retired_reason, gone_count FROM company_boards WHERE id = $1', [id])
    ).rows[0];
  const closed = async (id: string) =>
    (
      await tdb.pool.query<{ closed_at: Date | null; closed_reason: string | null }>(
        'SELECT closed_at, closed_reason FROM jobs WHERE id = $1',
        [id],
      )
    ).rows[0];
  /** A healthy board of the same system, read a moment ago: the host still answers. */
  const healthy = async (ats: string) => {
    const id = await board(ats, `up-${ats}`);
    await sys((tx) => recordHealthProbe(tx, id, { kind: 'ok' }));
  };
  const gone = (id: string, how: 'probe' | 'crawl') =>
    sys((tx) =>
      how === 'probe'
        ? recordHealthProbe(tx, id, { kind: 'gone' })
        : recordBoardCheck(tx, id, { status: 'gone' }),
    );
  const ageGone = (id: string, days: number) =>
    tdb.pool.query(
      `UPDATE company_boards SET gone_first_at = now() - make_interval(days => $2) WHERE id = $1`,
      [id, days],
    );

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
    company = await one(
      "INSERT INTO companies (name, normalized_name) VALUES ('Acme', 'acme') RETURNING id",
    );
  });

  it('T-829 AC 2: three 404s over at least three days, crawl or probe, retire the board and close its open jobs with board_gone', async () => {
    await healthy('lever');
    const id = await board('lever', 'acme');
    const open = await job(id);
    await gone(id, 'crawl');
    await gone(id, 'probe');
    await gone(id, 'crawl');
    // Three reads in a row, but within the first minute: not yet.
    expect(await state(id)).toMatchObject({ retired_at: null, gone_count: 3 });
    expect((await closed(open))?.closed_at).toBeNull();
    await ageGone(id, 4);
    await gone(id, 'crawl');
    expect(await state(id)).toMatchObject({ retired_reason: 'gone', gone_count: 4 });
    expect((await state(id))?.retired_at).not.toBeNull();
    expect(await closed(open)).toMatchObject({ closed_reason: 'board_gone' });
    expect((await closed(open))?.closed_at).not.toBeNull();
  });

  it('T-829 AC 2: two reads, or any clean read in between, never retire; a clean read clears the count', async () => {
    await healthy('lever');
    const id = await board('lever', 'acme');
    await gone(id, 'probe');
    await gone(id, 'probe');
    await ageGone(id, 10);
    expect((await state(id))?.retired_at).toBeNull();
    await sys((tx) => recordHealthProbe(tx, id, { kind: 'ok' }));
    expect(await state(id)).toMatchObject({ retired_at: null, gone_count: 0 });
    await gone(id, 'probe');
    await ageGone(id, 10);
    await gone(id, 'probe');
    expect((await state(id))?.retired_at).toBeNull();
  });

  it('T-829 AC 4: a host outage retires nothing, whether it answers 404 to everything or fails with errors', async () => {
    const a = await board('ashby', 'a');
    const b = await board('ashby', 'b');
    for (const id of [a, b]) {
      await gone(id, 'probe');
      await ageGone(id, 10);
      await gone(id, 'probe');
      await gone(id, 'probe');
    }
    expect([(await state(a))?.retired_at, (await state(b))?.retired_at]).toEqual([null, null]);
    const c = await board('workable', 'c');
    await board('workable', 'd');
    for (let i = 0; i < RETIRE_AFTER_ERRORS + 2; i++)
      await sys((tx) => recordHealthProbe(tx, c, { kind: 'error' }));
    expect((await state(c))?.retired_at).toBeNull();
    await healthy('workable');
    await sys((tx) => recordHealthProbe(tx, c, { kind: 'error' }));
    expect(await state(c)).toMatchObject({ retired_reason: 'errors' });
  });

  /** The third read of three days: the state a gone read leaves, then the retirement rule. */
  const retire = async (id: string) => {
    await tdb.pool.query(
      "UPDATE company_boards SET health = 'gone', gone_count = 3, gone_first_at = now() - interval '4 days' WHERE id = $1",
      [id],
    );
    return sys((tx) => settleRetirement(tx, id, 'gone'));
  };
  const jobRow = async (id: string) =>
    (
      await tdb.pool.query<{ duplicate_of: string | null; fp: string | null; changed: boolean }>(
        `SELECT duplicate_of, dedupe_fingerprint AS fp, content_changed_at IS NOT NULL AS changed
           FROM jobs WHERE id = $1`,
        [id],
      )
    ).rows[0];

  it('T-829 AC 2: a job with a copy on a live, confirmed board hands over to the newest copy, and is then closed', async () => {
    await healthy('lever');
    const dead = await board('lever', 'old');
    const live = await board('greenhouse', 'new');
    const original = await job(dead);
    const older = await job(live, original);
    const newest = await job(live, original);
    await tdb.pool.query(
      "UPDATE jobs SET first_seen_at = now() - interval '2 days', dedupe_fingerprint = 'f' WHERE id IN ($1, $2)",
      [older, original],
    );
    await tdb.pool.query('UPDATE jobs SET first_seen_at = now() WHERE id = $1', [newest]);
    await tdb.pool.query("UPDATE jobs SET dedupe_fingerprint = 'f' WHERE id = $1", [newest]);
    expect(await retire(dead)).toEqual({ retired: true, closed: 1, promoted: 1, kept: 0 });
    expect(await closed(original)).toMatchObject({ closed_reason: 'board_gone' });
    expect(await jobRow(newest)).toEqual({ duplicate_of: null, fp: null, changed: true });
    expect((await jobRow(older))?.duplicate_of).toBe(newest);
    expect((await closed(newest))?.closed_at).toBeNull();
    const left = await tdb.pool.query(
      'SELECT count(*)::int AS n FROM jobs WHERE board_id = $1 AND closed_at IS NULL',
      [dead],
    );
    expect(left.rows[0]).toEqual({ n: 0 });
  });

  it('T-829 AC 2: a copy on an unconfirmed board does not count; the original closes with nothing handed over', async () => {
    await healthy('lever');
    const dead = await board('lever', 'old');
    const unconfirmed = await one(
      "INSERT INTO company_boards (company_id, ats, slug) VALUES ($1, 'ashby', 'typed') RETURNING id",
      [company],
    );
    const original = await job(dead);
    const copy = await job(unconfirmed, original);
    expect(await retire(dead)).toEqual({ retired: true, closed: 1, promoted: 0, kept: 0 });
    expect(await closed(original)).toMatchObject({ closed_reason: 'board_gone' });
    expect((await jobRow(copy))?.duplicate_of).toBe(original);
  });

  it('T-829 AC 2: a retired board is probed once a month, and a clean answer brings it back', async () => {
    await healthy('lever');
    const id = await board('lever', 'acme');
    await ageGone(id, 4);
    await tdb.pool.query('UPDATE company_boards SET gone_count = 2 WHERE id = $1', [id]);
    await gone(id, 'probe');
    expect((await state(id))?.retired_at).not.toBeNull();
    const claim = () => sys((tx) => claimBoardsForHealthProbe(tx, 50));
    await tdb.pool.query(
      "UPDATE company_boards SET last_checked_at = now() - interval '20 days' WHERE id = $1",
      [id],
    );
    expect((await claim()).map((x) => x.id)).not.toContain(id);
    await tdb.pool.query(
      "UPDATE company_boards SET last_checked_at = now() - interval '31 days' WHERE id = $1",
      [id],
    );
    expect((await claim()).map((x) => x.id)).toContain(id);
    await sys((tx) => recordHealthProbe(tx, id, { kind: 'ok' }));
    expect(await state(id)).toMatchObject({
      retired_at: null,
      retired_reason: null,
      gone_count: 0,
    });
  });

  it('T-829 AC 1: the health pass claims boards of every connector, oldest first, so none stays unchecked', async () => {
    const systems = ['greenhouse', 'lever', 'ashby', 'recruitee', 'smartrecruiters', 'workable'];
    for (const ats of systems) await board(ats, `co-${ats}`);
    const claimed = await sys((tx) => claimBoardsForHealthProbe(tx, 50));
    expect(claimed.map((c) => c.ats).sort()).toEqual([...systems].sort());
    const stale = await tdb.pool.query(
      "SELECT count(*)::int AS n FROM company_boards WHERE last_checked_at IS NULL OR last_checked_at < now() - interval '7 days'",
    );
    expect(stale.rows[0]).toEqual({ n: 0 });
  });
});
