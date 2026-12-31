/**
 * T-950 §D3 on real Postgres 16: a board is claimed under a numbered lease, and every write of its
 * refresh is fenced on it. A worker whose lease was taken over writes nothing: no posting, no
 * closure, no cadence, no side effect of the listing.
 */
import type { TermsFlags } from '@autopilot/contracts';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  claimLeasedBoards,
  fenceBoard,
  LeaseLost,
  recordLeasedBoardCheck,
  releaseBoardLease,
  renewBoardLease,
  withBoardLease,
  type BoardLease,
} from './crawl-lease.js';
import {
  claimDueBoards,
  ensureJobSources,
  markPostingsSeen,
  upsertDiscoveredJobs,
  type DiscoveredJob,
} from './discovery.js';
import { recordPostingFormSchema } from './fill-session.js';
import { reconcileBoardListing } from './job-closure.js';
import type { Tx } from './tx.js';
import { claimBoardsForHealthProbe } from './registry.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from './__tests__/db.js';

const terms: TermsFlags = {
  v: 1,
  source: 'fixture_ats',
  access: 'public_api',
  automatedApply: 'allowed',
  attributionRequired: false,
  rawRetentionDays: 90,
  reviewedAt: '2026-12-19',
};
const job = (n: number): DiscoveredJob => ({
  externalId: `job-${String(n)}`,
  canonicalUrl: `https://boards.example/acme/${String(n)}`,
  title: `Engineer ${String(n)}`,
  descriptionText: `Build things, role ${String(n)}`,
  termsFlags: terms,
});

const T0 = new Date('2027-01-05T10:00:00.000Z');
const minutes = (n: number): Date => new Date(T0.getTime() + n * 60_000);

describe.skipIf(DATABASE_URL === undefined)('T-950 board leases (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: Awaited<ReturnType<typeof loginDataAccess>>;
  let boardId = '';
  let sourceId = '';
  const request = (reason: string) => ({ reason, trace: testTraceOrigin() });
  const sys = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
    data.withSystemTx({ scope: 'discovery', ...request('test') }, fn);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    await tdb.pool.query('DELETE FROM jobs');
    await tdb.pool.query("DELETE FROM job_sources WHERE key <> 'fixture_ats'");
    await tdb.pool.query('DELETE FROM company_boards');
    boardId = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO company_boards (ats, slug) VALUES ('fixture', 'acme') RETURNING id",
      )
    ).rows[0]?.id as string;
    sourceId = (
      await data.withSystemTx({ scope: 'discovery', ...request('seed') }, (tx) =>
        ensureJobSources(tx, [{ key: 'fixture_ats', name: 'Fixture', terms, licenceNote: 'test' }]),
      )
    ).get('fixture_ats') as string;
  });

  const claim = async (worker: string, now: Date, leaseSeconds = 120): Promise<BoardLease> => {
    const got = await data.withSystemTx({ scope: 'discovery', ...request('claim') }, (tx) =>
      claimLeasedBoards(tx, { worker, limit: 5, leaseSeconds, now }),
    );
    const lease = got[0]?.lease;
    if (lease === undefined) throw new Error('no board was claimed');
    return lease;
  };
  const board = async () =>
    (
      await tdb.pool.query<{
        lease_seq: string;
        leased_by: string | null;
        lease_until: Date | null;
        due_at: Date | null;
        refresh_interval_s: number;
        failure_count: number;
        health: string | null;
      }>(
        `SELECT lease_seq::text, leased_by, lease_until, due_at, refresh_interval_s, failure_count, health
           FROM company_boards WHERE id = $1`,
        [boardId],
      )
    ).rows[0];
  const jobs = async () =>
    (
      await tdb.pool.query<{ external_id: string; closed: boolean; title: string }>(
        'SELECT external_id, closed_at IS NOT NULL AS closed, title FROM jobs ORDER BY external_id',
      )
    ).rows;
  /** A whole refresh as the crawl writes it: postings, the closure pass and the board's record. */
  const refresh = (lease: BoardLease, ids: readonly number[], now: Date) =>
    withBoardLease(data, lease, request('refresh'), async (tx) => {
      await upsertDiscoveredJobs(tx, { sourceId, boardId, jobs: ids.map(job) });
      await reconcileBoardListing(tx, boardId, [
        { sourceId, externalIds: ids.map((n) => job(n).externalId) },
      ]);
      await recordLeasedBoardCheck(
        tx,
        lease,
        { status: 'ok', etag: null, next: { intervalS: 3600, dueInS: 3600 } },
        now,
      );
    });

  it('T-950 AC 2 numbers every claim, holds the lease until it expires, and frees it with the outcome', async () => {
    const a = await claim('worker-a', T0);
    expect(a).toEqual({ boardId, seq: 1, worker: 'worker-a' });
    expect((await board())?.lease_until).toEqual(minutes(2));
    // A claim while the lease runs finds nothing; once it has expired, the next number is issued.
    await expect(claim('worker-b', minutes(1))).rejects.toThrow('no board was claimed');
    const b = await claim('worker-b', minutes(3));
    expect(b).toEqual({ boardId, seq: 2, worker: 'worker-b' });
    await refresh(b, [1, 2], minutes(4));
    expect(await board()).toMatchObject({
      lease_seq: '2',
      leased_by: null,
      lease_until: null,
      health: 'ok',
    });
    expect((await jobs()).map((j) => j.external_id)).toEqual(['job-1', 'job-2']);
  });

  it('T-950 AC 2 refuses a late write from a worker whose lease was taken over, and changes nothing', async () => {
    const a = await claim('worker-a', T0);
    // Worker A stalls past its lease; worker B takes over and commits the whole listing.
    const b = await claim('worker-b', minutes(3));
    await refresh(b, [1, 2, 3, 4], minutes(4));
    const afterB = { board: await board(), jobs: await jobs() };
    // A's listing, with half the postings left out, arrives late.
    await expect(refresh(a, [1, 2], minutes(5))).rejects.toBeInstanceOf(LeaseLost);
    expect(await jobs()).toEqual(afterB.jobs);
    expect((await jobs()).every((j) => !j.closed)).toBe(true);
    expect(await board()).toEqual(afterB.board);
    const missing = await tdb.pool.query('SELECT 1 FROM jobs WHERE missing_count > 0');
    expect(missing.rowCount).toBe(0);
  });

  it('T-950 AC 2 refuses every fenced writer with a stale token', async () => {
    const stale = await claim('worker-a', T0);
    const fresh = await claim('worker-b', minutes(3));
    await refresh(fresh, [1, 2, 3], minutes(4));
    const before = {
      board: await board(),
      jobs: await tdb.pool.query('SELECT * FROM jobs ORDER BY external_id'),
      schemas: await tdb.pool.query('SELECT count(*)::int AS n FROM form_schemas'),
    };
    const lost = async (fn: (tx: never) => Promise<unknown>): Promise<void> => {
      await expect(
        withBoardLease(data, stale, request('stale writer'), fn as never),
      ).rejects.toBeInstanceOf(LeaseLost);
    };
    await lost((tx) => upsertDiscoveredJobs(tx, { sourceId, boardId, jobs: [job(9)] }));
    await lost((tx) =>
      markPostingsSeen(tx, {
        sourceId,
        boardId,
        seen: [{ externalId: 'job-1', listingHash: 'x' }],
      }),
    );
    await lost((tx) =>
      recordPostingFormSchema(tx, {
        boardId,
        externalId: 'job-1',
        ats: 'greenhouse',
        signature: 'api:stale',
        schema: { ats: 'greenhouse', fields: [] },
      }),
    );
    await lost((tx) => reconcileBoardListing(tx, boardId, []));
    await lost((tx) => recordLeasedBoardCheck(tx, stale, { status: 'failed' }));
    // The unfenced forms of the lease statements themselves match no row either.
    await sys(async (tx) => {
      expect(await renewBoardLease(tx, stale, 120, minutes(5))).toBe(false);
      expect(await releaseBoardLease(tx, stale)).toBe(false);
      await expect(fenceBoard(tx, stale)).rejects.toBeInstanceOf(LeaseLost);
    });
    expect(await board()).toEqual(before.board);
    expect((await tdb.pool.query('SELECT * FROM jobs ORDER BY external_id')).rows).toEqual(
      before.jobs.rows,
    );
    expect((await tdb.pool.query('SELECT count(*)::int AS n FROM form_schemas')).rows).toEqual(
      before.schemas.rows,
    );
  });

  it('T-950 AC 2 rolls back every side effect of a listing when the lease is lost', async () => {
    const stale = await claim('worker-a', T0);
    await claim('worker-b', minutes(3));
    // Anything a listing causes (a search row, an outbox message) is written in this callback, so it
    // shares the transaction with the fence. A job_sources row stands in for such a side effect.
    await expect(
      withBoardLease(data, stale, request('listing side effect'), async (tx) => {
        await ensureJobSources(tx, [
          {
            key: 'side_effect',
            name: 'Side effect',
            terms: { ...terms, source: 'side_effect' },
            licenceNote: 'test',
          },
        ]);
      }),
    ).rejects.toBeInstanceOf(LeaseLost);
    const rows = await tdb.pool.query("SELECT 1 FROM job_sources WHERE key = 'side_effect'");
    expect(rows.rowCount).toBe(0);
    // The same callback under a held lease commits, so the test above is not vacuous.
    const held = await claim('worker-c', minutes(10));
    await withBoardLease(data, held, request('listing side effect'), async (tx) => {
      await ensureJobSources(tx, [
        {
          key: 'side_effect',
          name: 'Side effect',
          terms: { ...terms, source: 'side_effect' },
          licenceNote: 'test',
        },
      ]);
    });
    expect(
      (await tdb.pool.query("SELECT 1 FROM job_sources WHERE key = 'side_effect'")).rowCount,
    ).toBe(1);
  });

  it('T-950 AC 2 renews a lease that is still ours and gives a deferred board back unchanged', async () => {
    const a = await claim('worker-a', T0);
    await sys(async (tx) => {
      expect(await renewBoardLease(tx, a, 120, minutes(1))).toBe(true);
    });
    expect((await board())?.lease_until).toEqual(minutes(3));
    // Still leased at minute 2.5, so nobody else can take it.
    await expect(claim('worker-b', new Date(minutes(2).getTime() + 30_000))).rejects.toThrow(
      'no board was claimed',
    );
    await sys(async (tx) => {
      expect(await releaseBoardLease(tx, a)).toBe(true);
    });
    expect(await board()).toMatchObject({ lease_seq: '1', leased_by: null, lease_until: null });
    expect((await board())?.failure_count).toBe(0);
  });

  it('T-950 AC 2 keeps the unleased claim and the health pass off a board whose lease is running', async () => {
    await claim('worker-a', new Date());
    await tdb.pool.query('UPDATE company_boards SET last_checked_at = NULL, due_at = NULL');
    const taken = await sys(async (tx) => ({
      due: await claimDueBoards(tx, 5),
      probe: await claimBoardsForHealthProbe(tx, 5),
    }));
    expect(taken.due).toEqual([]);
    expect(taken.probe).toEqual([]);
  });

  it('T-950 AC 2 reads time from the injected clock, and from the database when none is given', async () => {
    await claim('worker-a', T0, 600);
    expect((await board())?.lease_until).toEqual(minutes(10));
    await tdb.pool.query('UPDATE company_boards SET lease_until = NULL, last_checked_at = NULL');
    const before = Date.now();
    const got = await data.withSystemTx({ scope: 'discovery', ...request('claim') }, (tx) =>
      claimLeasedBoards(tx, { worker: 'worker-c', limit: 1, leaseSeconds: 60 }),
    );
    const until = (await board())?.lease_until?.getTime() ?? 0;
    expect(got).toHaveLength(1);
    expect(until).toBeGreaterThan(before + 50_000);
    expect(until).toBeLessThan(Date.now() + 70_000);
  });
});
