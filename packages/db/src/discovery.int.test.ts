/**
 * T-301 integration tests (real Postgres 16): every job row carries terms flags
 * (AC 3), sources are upserted with validated flags, and board claiming backs
 * off failing boards and never hands the same board to two workers.
 */
import { randomUUID } from 'node:crypto';
import type { TermsFlags } from '@autopilot/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from './client.js';
import {
  claimDueBoards,
  ensureJobSources,
  recordBoardCheck,
  upsertDiscoveredJobs,
} from './discovery.js';
import { withSystemTx } from './tx.js';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';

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
    withSystemTx(db, { scope: 'discovery', reason: 'test', traceId: randomUUID() }, fn);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = createDatabase(tdb.pool);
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
});
