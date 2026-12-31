/**
 * T-301 integration tests (real Postgres 16): every job row carries terms flags
 * (AC 3), sources are upserted with validated flags, and board claiming backs
 * off failing boards and never hands the same board to two workers.
 */
import type { TermsFlags } from '@autopilot/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import {
  type BoardCheck,
  claimDueBoards,
  ensureJobSources,
  loadListingHashes,
  markPostingsSeen,
  recordBoardCheck,
  upsertDiscoveredJobs,
} from './discovery.js';
import { withSystemTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
function code(err: unknown): string | undefined {
  const e = err as { code?: string; cause?: { code?: string } };
  return e.code ?? e.cause?.code;
}

const terms: TermsFlags = {
  v: 1,
  source: 'fixture_ats',
  access: 'public_api',
  automatedApply: 'allowed',
  attributionRequired: false,
  rawRetentionDays: 90,
  reviewedAt: '2026-12-19',
};

describe.skipIf(DATABASE_URL === undefined)('T-301 discovery persistence', () => {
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
  });

  const addBoard = async (slug: string, extra = '') =>
    (
      await tdb.pool.query<{ id: string }>(
        `INSERT INTO company_boards (ats, slug${extra === '' ? '' : ', retired_at'}) VALUES ('fixture', $1${extra === '' ? '' : ', now()'}) RETURNING id`,
        [slug],
      )
    ).rows[0]?.id as string;

  describe('terms flags on every job row (AC 3)', () => {
    it('a job row without terms flags is refused', async () => {
      await expect(
        tdb.pool.query("INSERT INTO jobs (title) VALUES ('No flags')").catch(code),
      ).resolves.toBe('23502');
    });

    it('a job row with incomplete terms flags is refused', async () => {
      await expect(
        tdb.pool
          .query(`INSERT INTO jobs (title, terms_flags) VALUES ('Bad', '{"v":1}'::jsonb)`)
          .catch(code),
      ).resolves.toBe('23514');
      await expect(
        tdb.pool
          .query(`INSERT INTO jobs (title, terms_flags) VALUES ('Bad', '[]'::jsonb)`)
          .catch(code),
      ).resolves.toBe('23514');
    });

    it('a source without terms flags is refused', async () => {
      await expect(
        tdb.pool.query("INSERT INTO job_sources (key, name) VALUES ('x', 'X')").catch(code),
      ).resolves.toBe('23502');
    });

    it('upserted jobs carry the source flags and refresh on re-sight', async () => {
      const boardId = await addBoard('acme');
      const n = await sys(async (tx) => {
        const ids = await ensureJobSources(tx, [
          { key: 'fixture_ats', name: 'Fixture', terms, licenceNote: 'test' },
        ]);
        const sourceId = ids.get('fixture_ats') ?? '';
        const job = {
          externalId: '101',
          canonicalUrl: 'https://board.fixture-ats.test/acme/jobs/101',
          title: 'Backend Engineer',
          termsFlags: terms,
        };
        await upsertDiscoveredJobs(tx, { sourceId, boardId, jobs: [job] });
        return upsertDiscoveredJobs(tx, {
          sourceId,
          boardId,
          jobs: [{ ...job, title: 'Senior Backend Engineer' }],
        });
      });
      expect(n).toBe(1);
      const rows = await tdb.pool.query<{ title: string; terms_flags: TermsFlags }>(
        'SELECT title, terms_flags FROM jobs',
      );
      expect(rows.rows).toEqual([{ title: 'Senior Backend Engineer', terms_flags: terms }]);
    });

    it('refuses invalid flags before reaching the database', async () => {
      await expect(
        sys((tx) =>
          ensureJobSources(tx, [
            {
              key: 'fixture_ats',
              name: 'F',
              terms: { ...terms, source: 'other' },
              licenceNote: 'x',
            },
          ]),
        ),
      ).rejects.toThrow(/name other/);
    });
  });

  describe('board claiming', () => {
    it('claims due boards once, skips retired ones, and stamps the lease', async () => {
      await addBoard('a');
      await addBoard('b');
      await addBoard('retired', 'retired');
      const first = await sys((tx) => claimDueBoards(tx, 10));
      expect(first.map((b) => b.slug).sort()).toEqual(['a', 'b']);
      expect(await sys((tx) => claimDueBoards(tx, 10))).toEqual([]);
    });

    it('concurrent workers never claim the same board', async () => {
      for (let i = 0; i < 20; i++) await addBoard(`c${String(i)}`);
      const [x, y] = await Promise.all([
        sys((tx) => claimDueBoards(tx, 15)),
        sys((tx) => claimDueBoards(tx, 15)),
      ]);
      const ids = [...x, ...y].map((b) => b.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toHaveLength(20);
    });

    it('records outcomes and backs off failing boards', async () => {
      const id = await addBoard('flaky');
      await sys((tx) => recordBoardCheck(tx, id, { status: 'failed' }));
      await sys((tx) => recordBoardCheck(tx, id, { status: 'failed' }));
      // Checked 3 hours ago with 2 failures: due after 4 hours, so not yet.
      await tdb.pool.query(
        "UPDATE company_boards SET last_checked_at = now() - interval '3 hours' WHERE id = $1",
        [id],
      );
      expect(await sys((tx) => claimDueBoards(tx, 10))).toEqual([]);
      await tdb.pool.query(
        "UPDATE company_boards SET last_checked_at = now() - interval '5 hours' WHERE id = $1",
        [id],
      );
      expect((await sys((tx) => claimDueBoards(tx, 10))).map((b) => b.id)).toEqual([id]);
      await sys((tx) => recordBoardCheck(tx, id, { status: 'ok', etag: '"e9"' }));
      const r = await tdb.pool.query<{ health: string; failure_count: number; etag: string }>(
        'SELECT health, failure_count, etag FROM company_boards WHERE id = $1',
        [id],
      );
      expect(r.rows[0]).toEqual({ health: 'ok', failure_count: 0, etag: '"e9"' });
    });
  });

  describe('adaptive cadence and detail on change (T-714 §3, §4)', () => {
    const board = async (id: string) =>
      (
        await tdb.pool.query<{
          refresh_interval_s: number;
          due_in_s: number | null;
          listing_hash: string | null;
          last_modified: string | null;
          etag: string | null;
          changed: boolean;
          detail_sweep_seq: number;
          swept: boolean;
        }>(
          `SELECT refresh_interval_s, extract(epoch FROM due_at - now())::int AS due_in_s,
                  listing_hash, last_modified, etag, last_changed_at IS NOT NULL AS changed,
                  detail_sweep_seq, detail_refreshed_at IS NOT NULL AS swept
             FROM company_boards WHERE id = $1`,
          [id],
        )
      ).rows[0];

    it('a new board starts hourly with the sweep due, and claims return its cadence state', async () => {
      const id = await addBoard('fresh');
      const [claimed] = await sys((tx) => claimDueBoards(tx, 10));
      expect(claimed).toEqual({
        id,
        ats: 'fixture',
        slug: 'fresh',
        url: null,
        etag: null,
        lastModified: null,
        listingHash: null,
        refreshIntervalS: 3600,
        sweepBucket: 0,
        hasDemand: false,
        closurePending: false,
      });
    });

    it('records the next interval and due time; the board is not due before it', async () => {
      const id = await addBoard('cadence');
      await sys((tx) => claimDueBoards(tx, 10));
      await sys((tx) =>
        recordBoardCheck(tx, id, {
          status: 'ok',
          etag: '"e1"',
          lastModified: 'Sat, 19 Dec 2026 10:00:00 GMT',
          listingHash: 'h1',
          changed: true,
          swept: true,
          next: { intervalS: 3600, dueInS: 3500 },
        }),
      );
      expect(await board(id)).toEqual({
        refresh_interval_s: 3600,
        due_in_s: 3500,
        listing_hash: 'h1',
        last_modified: 'Sat, 19 Dec 2026 10:00:00 GMT',
        etag: '"e1"',
        changed: true,
        detail_sweep_seq: 1,
        swept: true,
      });
      // Not due yet, even though last_checked_at is old: due_at decides.
      await tdb.pool.query(
        "UPDATE company_boards SET last_checked_at = now() - interval '2 days' WHERE id = $1",
        [id],
      );
      expect(await sys((tx) => claimDueBoards(tx, 10))).toEqual([]);
      await tdb.pool.query(
        "UPDATE company_boards SET due_at = now() - interval '1 second' WHERE id = $1",
        [id],
      );
      const [again] = await sys((tx) => claimDueBoards(tx, 10));
      // Swept within the day: no sweep bucket; the validators and hash come back.
      expect(again).toMatchObject({
        id,
        etag: '"e1"',
        lastModified: 'Sat, 19 Dec 2026 10:00:00 GMT',
        listingHash: 'h1',
        sweepBucket: null,
      });
      expect((await board(id))?.due_in_s).toBeNull();
    });

    it('keeps a due time that was set while the check ran, so a "check now" is never lost', async () => {
      // The claim clears due_at, so one present when the check is recorded was asked for later.
      const cases: [string, BoardCheck][] = [
        ['asked-ok', { status: 'ok', etag: null, next: { intervalS: 3600, dueInS: 3500 } }],
        ['asked-none', { status: 'ok', etag: null }],
        ['asked-quiet', { status: 'not_modified', next: { intervalS: 5400, dueInS: 5000 } }],
      ];
      for (const [slug, check] of cases) {
        const id = await addBoard(slug);
        await sys((tx) => claimDueBoards(tx, 10));
        await tdb.pool.query('UPDATE company_boards SET due_at = now() WHERE id = $1', [id]);
        await sys((tx) => recordBoardCheck(tx, id, check));
        const claimed = await sys((tx) => claimDueBoards(tx, 10));
        expect(
          claimed.map((b) => b.id),
          slug,
        ).toContain(id);
      }
    });

    it('stores Last-Modified only as printable text of at most 64 chars', async () => {
      const id = await addBoard('lm');
      await sys((tx) =>
        recordBoardCheck(tx, id, { status: 'ok', etag: null, lastModified: 'a\r\nb' }),
      );
      expect((await board(id))?.last_modified).toBeNull();
      await sys((tx) =>
        recordBoardCheck(tx, id, { status: 'ok', etag: null, lastModified: 'x'.repeat(65) }),
      );
      expect((await board(id))?.last_modified).toBeNull();
    });

    it('not_modified keeps the hash, updates validators when given, and stretches the interval', async () => {
      const id = await addBoard('quiet');
      await sys((tx) =>
        recordBoardCheck(tx, id, { status: 'ok', etag: '"e1"', listingHash: 'h1', changed: true }),
      );
      await sys((tx) =>
        recordBoardCheck(tx, id, {
          status: 'not_modified',
          etag: '"e2"',
          next: { intervalS: 5400, dueInS: 5000 },
        }),
      );
      expect(await board(id)).toMatchObject({
        refresh_interval_s: 5400,
        due_in_s: 5000,
        listing_hash: 'h1',
        etag: '"e2"',
      });
    });

    it('clamps the interval to the column range and a failure falls back to the backoff rule', async () => {
      const id = await addBoard('clamp');
      await sys((tx) =>
        recordBoardCheck(tx, id, {
          status: 'not_modified',
          next: { intervalS: 10 ** 9, dueInS: 10 ** 9 },
        }),
      );
      expect(await board(id)).toMatchObject({ refresh_interval_s: 86_400, due_in_s: 95_040 });
      await sys((tx) => recordBoardCheck(tx, id, { status: 'failed' }));
      expect((await board(id))?.due_in_s).toBeNull();
      await expect(
        tdb.pool.query('UPDATE company_boards SET refresh_interval_s = 60 WHERE id = $1', [id]),
      ).rejects.toMatchObject({ code: '23514' });
    });

    it('the sweep bucket rotates once a day', async () => {
      const id = await addBoard('sweep');
      for (let day = 0; day < 3; day += 1) {
        const [c] = await sys((tx) => claimDueBoards(tx, 10));
        expect(c?.sweepBucket).toBe(day);
        await sys((tx) =>
          recordBoardCheck(tx, id, { status: 'ok', etag: null, listingHash: 'h', swept: true }),
        );
        await tdb.pool.query(
          `UPDATE company_boards SET detail_refreshed_at = now() - interval '25 hours',
                                     last_checked_at = NULL WHERE id = $1`,
          [id],
        );
      }
    });

    it('stores listing hashes on upsert, loads them in one query, and marks unchanged postings seen', async () => {
      const ids = await sys((tx) =>
        ensureJobSources(tx, [
          { key: 'fixture_ats', name: 'Fixture', terms, licenceNote: 'test fixture' },
        ]),
      );
      const sourceId = ids.get('fixture_ats') as string;
      const boardId = await addBoard('seen');
      const job = (n: number, hash?: string) => ({
        externalId: `x${String(n)}`,
        canonicalUrl: `https://example.com/jobs/${String(n)}`,
        title: `Engineer ${String(n)}`,
        termsFlags: terms,
        ...(hash === undefined ? {} : { listingHash: hash }),
      });
      await sys((tx) =>
        upsertDiscoveredJobs(tx, { sourceId, boardId, jobs: [job(1, 'a1'), job(2, 'a2'), job(3)] }),
      );
      expect(await sys((tx) => loadListingHashes(tx, boardId))).toEqual(
        new Map([
          ['x1', 'a1'],
          ['x2', 'a2'],
        ]),
      );
      await tdb.pool.query(
        `UPDATE jobs SET last_seen_at = now() - interval '1 day', missing_count = 1,
                         first_missing_at = now() - interval '1 day',
                         closed_at = CASE WHEN external_id = 'x2' THEN now() END`,
      );
      const before = await tdb.pool.query<{
        external_id: string;
        content_hash: string;
        version: number;
      }>('SELECT external_id, content_hash, version FROM jobs ORDER BY external_id');
      const touched = await sys((tx) =>
        markPostingsSeen(tx, {
          sourceId,
          boardId,
          seen: [
            { externalId: 'x1', listingHash: 'a1' },
            { externalId: 'x2', listingHash: 'a2' },
            { externalId: 'x3', listingHash: 'stale' }, // no stored hash: not touched
          ],
        }),
      );
      expect(touched).toBe(2);
      const after = await tdb.pool.query<{
        external_id: string;
        fresh: boolean;
        open: boolean;
        missing_count: number;
      }>(
        `SELECT external_id, last_seen_at > now() - interval '1 minute' AS fresh,
                closed_at IS NULL AS open, missing_count
           FROM jobs ORDER BY external_id`,
      );
      expect(after.rows).toEqual([
        { external_id: 'x1', fresh: true, open: true, missing_count: 0 },
        { external_id: 'x2', fresh: true, open: true, missing_count: 0 },
        { external_id: 'x3', fresh: false, open: true, missing_count: 1 },
      ]);
      const content = await tdb.pool.query<{
        external_id: string;
        content_hash: string;
        version: number;
      }>('SELECT external_id, content_hash, version FROM jobs ORDER BY external_id');
      expect(content.rows).toEqual(before.rows);
      expect(await sys((tx) => markPostingsSeen(tx, { sourceId, boardId, seen: [] }))).toBe(0);
      // x3 is still counting an absence, so the board's next claim asks for a full listing.
      await tdb.pool.query('UPDATE company_boards SET last_checked_at = NULL, due_at = NULL');
      const [claimed] = await sys((tx) => claimDueBoards(tx, 10));
      expect(claimed).toMatchObject({ id: boardId, closurePending: true });
    });
  });
});
