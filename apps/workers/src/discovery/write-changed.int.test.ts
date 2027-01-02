/**
 * T-826 on real Postgres: a refresh writes the postings that changed and leaves every other row of
 * `jobs` alone, unlocked as well as unwritten, while closing and last-seen times stay right.
 *
 * T826_JOBS sets the size of the write-ahead log measurement; nightly runs it at 300,000.
 */
import type { TermsFlags } from '@autopilot/contracts';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { ensureJobSources, hydrateRoles, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { originIt } from '@autopilot/observability/testing';
import type { BoardRef, JobRecord, RefreshWrite } from '@autopilot/sources';
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import { dbBoardStore } from './tick.js';

const it = originIt(vitestIt);

const terms: TermsFlags = {
  v: 1,
  source: 'fixture_ats',
  access: 'public_api',
  automatedApply: 'allowed',
  attributionRequired: false,
  rawRetentionDays: 90,
  reviewedAt: '2026-12-19',
};
const JOBS = Number(process.env['T826_JOBS'] ?? 30_000);
const PER_BOARD = 100;

/** About 3 KB of text that does not compress away, as a posting's. */
function text(seed: number): string {
  let x = seed + 1;
  const words: string[] = [];
  for (let i = 0; i < 420; i++) {
    x = (x * 48_271) % 2_147_483_647;
    words.push(x.toString(36));
  }
  return words.join(' ');
}

describe.skipIf(DATABASE_URL === undefined)('T-826 a refresh writes only what changed', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let sources: ReadonlyMap<string, string>;
  const q = async <T extends object>(sql: string, args: unknown[] = []): Promise<T[]> =>
    (await tdb.pool.query<T>(sql, args)).rows;

  const record = (board: BoardRef, n: number, over: Partial<JobRecord> = {}): JobRecord => ({
    externalId: `${board.slug}-${String(n)}`,
    canonicalUrl: `https://boards.example/${board.slug}/${String(n)}`,
    title: `Engineer ${String(n)}`,
    location: 'Austin, TX',
    descriptionText: text(n),
    postedAt: new Date('2026-12-01T00:00:00Z'),
    sourceKey: 'fixture_ats',
    boardId: board.id,
    termsFlags: terms,
    listingHash: `h${String(n)}`,
    ...over,
  });
  const store = () => dbBoardStore(data, sources);
  const claim = async (limit = 1) => {
    await q('UPDATE company_boards SET due_at = NULL, last_checked_at = NULL');
    const s = store();
    return { store: s, boards: await s.claimDue(limit) };
  };
  const ok = (over: { changed: boolean }) =>
    ({
      status: 'ok',
      etag: null,
      lastModified: null,
      listingHash: 'l',
      jobs: 0,
      unchanged: 0,
      details: 0,
      swept: false,
      next: { intervalS: 3600, dueInS: 3600 },
      ...over,
    }) as const;
  /** One refresh of the only board: what the listing named, as the crawl hands it to the store. */
  const refresh = async (
    make: (board: BoardRef) => readonly JobRecord[],
    over: Partial<RefreshWrite> = {},
  ) => {
    const c = await claim();
    const board = c.boards[0];
    if (board === undefined || c.store.commit === undefined) throw new Error('no board claimed');
    const write = { jobs: make(board), unchanged: [], complete: true, ...over };
    await c.store.commit(board, ok({ changed: true }), write);
  };
  /** Where each row lives and who last wrote or locked it: any write, or row lock, changes this. */
  const rows = async () =>
    new Map(
      (
        await q<{ id: string; at: string }>(
          `SELECT external_id AS id, ctid::text || '/' || xmin::text || '/' || xmax::text AS at FROM jobs`,
        )
      ).map((r) => [r.id, r.at]),
    );
  const moved = (before: Map<string, string>, after: Map<string, string>) =>
    [...after].filter(([id, at]) => before.get(id) !== at).map(([id]) => id);
  const board = (slug: string) =>
    q(`INSERT INTO company_boards (ats, slug, confirmed_via) VALUES ('fixture', $1, 'import')`, [
      slug,
    ]);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    sources = await data.withSystemTx(
      { scope: 'discovery', reason: 'test', trace: testTraceOrigin() },
      (tx) =>
        ensureJobSources(tx, [{ key: 'fixture_ats', name: 'Fixture', terms, licenceNote: 'test' }]),
    );
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    await q('DELETE FROM jobs');
    await q('DELETE FROM company_boards');
  });

  const n500 = Array.from({ length: 500 }, (_, i) => i + 1);

  it('T-826 AC 1: a 500-posting board where one posting changed updates one job row', async () => {
    await board('acme');
    await refresh((b) => n500.map((n) => record(b, n)));
    const before = await rows();
    expect(before.size).toBe(500);
    await refresh((b) => n500.map((n) => record(b, n)));
    expect(moved(before, await rows())).toEqual([]);

    await refresh((b) =>
      n500.map((n) =>
        n === 7 ? record(b, n, { title: 'Staff Engineer', listingHash: 'h7b' }) : record(b, n),
      ),
    );
    expect(moved(before, await rows())).toEqual(['acme-7']);
    expect(await q("SELECT title, version FROM jobs WHERE external_id = 'acme-7'")).toEqual([
      { title: 'Staff Engineer', version: 2 },
    ]);
  });

  it('T-826: our own new reading of the same entry is written', async () => {
    await board('acme');
    await refresh((b) => [record(b, 1), record(b, 2), record(b, 3)]);
    await refresh((b) => [
      record(b, 1, { canonicalUrl: 'https://boards.example/acme/one' }),
      record(b, 2, { descriptionText: 'Cleaned text' }),
      record(b, 3),
    ]);
    expect(
      await q('SELECT external_id AS id, canonical_url AS url, version FROM jobs ORDER BY 1'),
    ).toEqual([
      { id: 'acme-1', url: 'https://boards.example/acme/one', version: 1 },
      { id: 'acme-2', url: 'https://boards.example/acme/2', version: 2 },
      { id: 'acme-3', url: 'https://boards.example/acme/3', version: 1 },
    ]);
  });

  it('T-826: pay and work type read from the text stay when only the list entry changed', async () => {
    await board('acme');
    await refresh((b) => [record(b, 1)]);
    // What the rules step writes: it runs once per content hash, so nothing would write it again.
    await q(`UPDATE jobs SET remote_type = 'remote', pay_min = 104000, comp_min = 104000,
             comp_currency = 'USD', comp_source = 'text', enrich_status = 'done'`);
    await refresh((b) => [record(b, 1, { listingHash: 'h1b' })]);
    expect(
      await q(
        'SELECT remote_type, pay_min::int, comp_min, comp_currency, listing_hash, version FROM jobs',
      ),
    ).toEqual([
      {
        remote_type: 'remote',
        pay_min: 104000,
        comp_min: 104000,
        comp_currency: 'USD',
        listing_hash: 'h1b',
        version: 1,
      },
    ]);
    // New text is read again, so the old reading goes.
    await refresh((b) => [record(b, 1, { listingHash: 'h1c', descriptionText: 'On site' })]);
    expect(await q('SELECT remote_type, pay_min, enrich_status FROM jobs')).toEqual([
      { remote_type: null, pay_min: null, enrich_status: 'pending' },
    ]);
  });

  const seen = async (id: string) =>
    (
      await q<{ own: string; board: string | null; missing: number; open: boolean }>(
        `SELECT round(extract(epoch FROM now() - j.last_seen_at) / 3600)::text AS own,
                round(extract(epoch FROM now() - b.listed_at) / 3600)::text AS board,
                j.missing_count AS missing, j.closed_at IS NULL AS open
           FROM jobs j JOIN company_boards b ON b.id = j.board_id WHERE j.external_id = $1`,
        [id],
      )
    )[0];
  const passed = (hours: number) =>
    q(
      `WITH b AS (UPDATE company_boards SET listed_at = listed_at - make_interval(hours => $1))
       UPDATE jobs SET last_seen_at = last_seen_at - make_interval(hours => $1),
              first_missing_at = first_missing_at - make_interval(hours => $1)`,
      [hours],
    );

  it('T-826 AC 3: the board carries the mark, and a posting that leaves keeps its last one', async () => {
    await board('acme');
    const list = (ids: readonly number[]) => refresh((b) => ids.map((n) => record(b, n)));
    await list([1, 2, 3]);
    await passed(48);
    await list([1, 2, 3]);
    expect(await seen('acme-3')).toEqual({ own: '48', board: '0', missing: 0, open: true });
    await passed(10);
    await list([1, 2]);
    // Last on the site ten hours ago, not when it was stored.
    expect(await seen('acme-3')).toEqual({ own: '10', board: '0', missing: 1, open: true });
    await passed(7);
    await list([1, 2]);
    expect(await seen('acme-3')).toEqual({ own: '17', board: '0', missing: 1, open: false });
    await list([1, 2, 3]);
    expect(await seen('acme-3')).toEqual({ own: '0', board: '0', missing: 0, open: true });
  });

  it('T-826: a cut-short or empty listing takes the board mark back, and an unchanged one follows', async () => {
    await board('acme');
    await refresh((b) => [record(b, 1), record(b, 2)]);
    await passed(5);
    await refresh((b) => [record(b, 1)], { complete: false });
    // Posting 1 was named; posting 2 was last seen with the whole board, five hours ago.
    expect(await seen('acme-1')).toEqual({ own: '0', board: null, missing: 0, open: true });
    expect(await seen('acme-2')).toEqual({ own: '5', board: null, missing: 0, open: true });
    const unchanged = async () => {
      const c = await claim();
      const b = c.boards[0];
      if (b === undefined) throw new Error('no board');
      await c.store.commit?.(
        b,
        { status: 'not_modified', next: { intervalS: 3600, dueInS: 3600 } },
        null,
      );
    };
    await unchanged();
    expect((await seen('acme-2'))?.board).toBeNull();
    await refresh((b) => [record(b, 1), record(b, 2)]);
    await passed(5);
    await unchanged();
    expect(await seen('acme-2')).toMatchObject({ own: '10', board: '0' });
    await refresh(() => []);
    expect(await seen('acme-2')).toEqual({ own: '0', board: null, missing: 0, open: true });
  });

  it('T-826: a posting whose owner is retired is taken over, and marked, when another board lists it', async () => {
    await board('acme');
    const shared = { externalId: 'shared', canonicalUrl: 'https://boards.example/shared' };
    const list = () => refresh((b) => [record(b, 1, shared)]);
    await list();
    // The board that stored the posting is retired; a second one lists the same posting. T-828 part 1c (D8): an
    // owner that no longer vouches for a job loses it. A job whose owner is active stays with it
    // (packages/db/src/board-owner.int.test.ts).
    await q("UPDATE company_boards SET slug = 'old', retired_at = now()");
    await board('acme');
    await passed(48);
    await list();
    expect(await seen('shared')).toMatchObject({ own: '0', board: '0', open: true });
    const owner = await q<{ same: boolean }>(
      "SELECT j.board_id = b.id AS same FROM jobs j, company_boards b WHERE b.slug = 'acme'",
    );
    expect(owner).toEqual([{ same: true }]);
  });

  it('T-826: a held mass close leaves no job seen that the listing did not name', async () => {
    await board('acme');
    const list = (ids: readonly number[]) => refresh((b) => ids.map((n) => record(b, n)));
    const twenty = n500.slice(0, 20);
    await list(twenty);
    await passed(48);
    await list(twenty);
    await list([1, 2, 3, 4, 5, 20]); // fourteen go missing
    await passed(7);
    await list([1, 2, 3, 4]); // closing fourteen of twenty is held; 5 and 20 are absent once
    expect(await seen('acme-1')).toEqual({ own: '0', board: null, missing: 0, open: true });
    expect(await seen('acme-5')).toEqual({ own: '7', board: null, missing: 0, open: true });
    expect(await seen('acme-6')).toEqual({ own: '7', board: null, missing: 1, open: true });
  });

  it('T-826: people are shown the time the posting was last on the site', async () => {
    await board('acme');
    await refresh((b) => [record(b, 1)]);
    await passed(72);
    await refresh((b) => [record(b, 1)]);
    const [role] = await q<{ id: string }>(
      `WITH r AS (INSERT INTO job_roles (primary_job_id) SELECT id FROM jobs RETURNING id, primary_job_id),
            j AS (UPDATE jobs SET role_id = r.id FROM r WHERE jobs.id = r.primary_job_id)
       INSERT INTO job_search (role_id, primary_job_id, doc, first_listed_at, sponsorship, content_hash)
       SELECT id, primary_job_id, ''::tsvector, now(), 'unknown', 'x' FROM r RETURNING role_id AS id`,
    );
    const view = await data.withSystemTx(
      { scope: 'discovery', reason: 'test', trace: testTraceOrigin() },
      (tx) => hydrateRoles(tx, [role?.id ?? '']),
    );
    const at = view.get(role?.id ?? '')?.postings[0]?.lastSeenAt;
    expect(Date.now() - new Date(at ?? 0).getTime()).toBeLessThan(60_000);
  });

  it('T-826 AC 2: a day of refreshes of unchanged jobs writes under 1% of the job table to the log', async () => {
    const boards = Math.ceil(JOBS / PER_BOARD);
    await q(
      `INSERT INTO company_boards (ats, slug) SELECT 'fixture', 'b' || g FROM generate_series(1, $1) g`,
      [boards],
    );
    /** Reads every board once, in full, and answers with the bytes that went to the log. */
    const day = async (): Promise<number> => {
      await q('UPDATE company_boards SET due_at = NULL, last_checked_at = NULL');
      const from = await lsn();
      const s = store();
      for (;;) {
        const claimed = await s.claimDue(20);
        if (claimed.length === 0) return since(from);
        await Promise.all(
          claimed.map(async (b) => {
            const jobs = Array.from({ length: PER_BOARD }, (_, n) => record(b, n));
            await s.commit?.(b, ok({ changed: false }), { jobs, unchanged: [], complete: true });
          }),
        );
      }
    };
    const lsn = async () =>
      (await q<{ l: string }>('SELECT pg_current_wal_lsn()::text AS l'))[0]?.l ?? '';
    const since = async (from: string) =>
      Number(
        (
          await q<{ n: string }>(
            'SELECT pg_wal_lsn_diff(pg_current_wal_lsn(), $1::pg_lsn)::text AS n',
            [from],
          )
        )[0]?.n,
      );
    await day(); // the first load
    await q('VACUUM ANALYZE jobs');
    const size = Number((await q<{ n: string }>("SELECT pg_table_size('jobs')::text AS n"))[0]?.n);
    const before = await rows();
    expect(before.size).toBe(boards * PER_BOARD);
    // A board that does not change is read once a day (T-714 §3.2), in the worst case in full: the
    // day's sweep asks for the listing itself. The log then holds only the board's bookkeeping,
    // about 2 KB a read whatever its size, and not a byte for its jobs.
    // The log is the whole server's: a clean-up that Postgres starts by itself can land in one of
    // the days (measured: 1 to 4 MB, about one run in fourteen). Others can only add to it, so the
    // smallest of three days is the closest to what a refresh writes.
    const written = Math.min(await day(), await day(), await day());
    console.log(
      `T-826: ${String(before.size)} jobs, table ${String(Math.round(size / 1e6))} MB, log ${(written / 1e6).toFixed(2)} MB (${((100 * written) / size).toFixed(2)}%)`,
    );
    expect(moved(before, await rows())).toEqual([]);
    expect(written).toBeLessThan(size / 100);
  }, 600_000);
});
