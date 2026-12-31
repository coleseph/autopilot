/**
 * T-821 on real Postgres 16: the posting detail queue. Claim order and one batch per board, the
 * fences of a detail commit (lease number from a sequence, listing hash, board lock), what a
 * changed listing cancels, the final states and what readers then see, and the closure pass.
 */
import type { TermsFlags } from '@autopilot/contracts';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { claimDetailBatch, renewDetailLease, type DetailBatch } from './crawl-detail-claim.js';
import { commitDetailBatch } from './crawl-detail-commit.js';
import { enqueueDetails, type DetailEnqueue, type DetailReason } from './crawl-detail.js';
import { claimLeasedBoards, recordLeasedBoardCheck, withBoardLease } from './crawl-lease.js';
import { ensureJobSources, upsertDiscoveredJobs, type DiscoveredJob } from './discovery.js';
import { reconcileBoardListing } from './job-closure.js';
import type { Tx } from './tx.js';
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
const job = (n: number, title = `Engineer ${String(n)}`): DiscoveredJob => ({
  externalId: `job-${String(n)}`,
  canonicalUrl: `https://boards.example/acme/${String(n)}`,
  title,
  descriptionText: `Build things, role ${String(n)}`,
  termsFlags: terms,
  listingHash: `h-${String(n)}`,
});
const want = (
  n: number,
  reason: DetailReason = 'new',
  extra: Partial<DetailEnqueue> = {},
): DetailEnqueue => ({
  externalId: `job-${String(n)}`,
  listingHash: `h-${String(n)}`,
  ref: { v: 1, slug: 'acme', id: `job-${String(n)}` },
  reason,
  ...extra,
});

const T0 = new Date('2027-01-05T10:00:00.000Z');
const minutes = (n: number): Date => new Date(T0.getTime() + n * 60_000);
const LANE = 'ats_feed';

describe.skipIf(DATABASE_URL === undefined)('T-821 posting detail queue (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: Awaited<ReturnType<typeof loginDataAccess>>;
  let boardId = '';
  let sourceId = '';
  const request = (reason: string) => ({ reason, trace: testTraceOrigin() });
  const sys = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
    data.withSystemTx({ scope: 'discovery', ...request('test') }, fn);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 6 });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  const addBoard = async (slug: string): Promise<string> =>
    (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO company_boards (ats, slug) VALUES ('greenhouse', $1) RETURNING id",
        [slug],
      )
    ).rows[0]?.id as string;

  beforeEach(async () => {
    await tdb.pool.query('DELETE FROM jobs');
    await tdb.pool.query('DELETE FROM crawl_host_holds');
    await tdb.pool.query('DELETE FROM company_boards');
    boardId = await addBoard('acme');
    sourceId = (
      await sys((tx) =>
        ensureJobSources(tx, [{ key: 'fixture_ats', name: 'Fixture', terms, licenceNote: 'test' }]),
      )
    ).get('fixture_ats') as string;
  });

  /** A list step: the postings and the details they want, as the fenced listing writes them. */
  const list = async (
    ids: readonly number[],
    wanted: readonly DetailEnqueue[],
    now: Date,
    board = boardId,
    jobs: readonly DiscoveredJob[] = ids.map((n) => job(n)),
  ): Promise<void> => {
    await sys(async (tx) => {
      await upsertDiscoveredJobs(tx, { sourceId, boardId: board, jobs });
      await enqueueDetails(tx, { boardId: board, sourceId, entries: wanted, now });
    });
  };
  const claim = (worker: string, now: Date, extra: { limit?: number; skipHosts?: string[] } = {}) =>
    sys((tx) =>
      claimDetailBatch(tx, { lane: LANE, worker, leaseSeconds: 120, limit: 10, now, ...extra }),
    );
  const mustClaim = async (worker: string, now: Date, limit = 10): Promise<DetailBatch> => {
    const b = await claim(worker, now, { limit });
    if (b === null) throw new Error('no batch was claimed');
    return b;
  };
  const queue = async () =>
    (
      await tdb.pool.query<{
        external_id: string;
        state: string;
        reason: string;
        priority: number;
        unreadable_count: number;
        leased: boolean;
      }>(
        `SELECT j.external_id, q.state, q.reason, q.priority, q.unreadable_count,
                (q.leased_by IS NOT NULL) AS leased
           FROM posting_detail_queue q JOIN jobs j ON j.id = q.job_id ORDER BY j.external_id`,
      )
    ).rows;
  const jobRow = async (n: number) =>
    (
      await tdb.pool.query<{
        id: string;
        pay_min: string | null;
        version: number;
        enrich_status: string;
        content_hash: string;
        closed: boolean;
        title: string;
      }>(
        `SELECT id, pay_min::text, version, enrich_status, content_hash, closed_at IS NOT NULL AS closed,
                title FROM jobs WHERE external_id = $1`,
        [`job-${String(n)}`],
      )
    ).rows[0];
  const idsOf = (b: DetailBatch): string[] => b.items.map((i) => i.externalId);
  const read = (b: DetailBatch, pay = 100_000) =>
    b.items.map((i) => ({
      jobId: i.jobId,
      kind: 'read' as const,
      columns: { pay: { min: pay, max: pay + 1, currency: 'USD' } },
    }));

  it('claims wanted postings first, then new, changed and swept, oldest first (T-821 AC 2)', async () => {
    await list([1, 2, 3, 4], [want(1, 'sweep'), want(2, 'changed')], T0);
    await list([], [want(3, 'new')], minutes(1), boardId, []);
    await list([], [want(4, 'sweep', { wanted: true })], minutes(2), boardId, []);
    const b = await mustClaim('w1', minutes(3));
    expect(idsOf(b)).toEqual(['job-4', 'job-3', 'job-2', 'job-1']);
    expect(b.board).toMatchObject({ ats: 'greenhouse', slug: 'acme' });
  });

  it('a stopped worker loses at most one batch of a board, and the next claim continues after the committed ones (T-821 AC 2)', async () => {
    const ids = Array.from({ length: 25 }, (_, i) => i + 1);
    await list(
      ids,
      ids.map((n) => want(n)),
      T0,
    );
    const first = await mustClaim('w1', T0);
    expect(first.items).toHaveLength(10);
    await sys((tx) => commitDetailBatch(tx, first.lease, read(first), T0));
    // The worker takes a second batch and dies with it.
    const second = await mustClaim('w1', minutes(1));
    expect(second.items).toHaveLength(10);
    // While that lease runs, no other batch of the board is given out.
    expect(await claim('w2', minutes(2))).toBeNull();
    // After it expires the next claim takes the same ten again, not the committed ones.
    const again = await mustClaim('w2', minutes(4));
    expect(idsOf(again).sort()).toEqual(idsOf(second).sort());
    expect(again.lease.seq).toBeGreaterThan(second.lease.seq);
    // The dead worker's late commit writes nothing.
    const late = await sys((tx) =>
      commitDetailBatch(tx, second.lease, read(second, 1), minutes(4)),
    );
    expect(late).toMatchObject({ read: 0, superseded: 10 });
    const lost = Number(second.items[0]?.externalId.slice(4));
    expect((await jobRow(lost))?.pay_min ?? null).toBeNull();
    await sys((tx) => commitDetailBatch(tx, again.lease, read(again), minutes(4)));
    const rest = await mustClaim('w2', minutes(5));
    expect(rest.items).toHaveLength(5);
    expect((await queue()).length).toBe(5);
  });

  it('two claims at the same moment never hold batches of one board (T-821 AC 2)', async () => {
    const ids = Array.from({ length: 40 }, (_, i) => i + 1);
    await list(
      ids,
      ids.map((n) => want(n)),
      T0,
    );
    for (let round = 0; round < 5; round += 1) {
      const at = minutes(round * 10);
      const got = await Promise.all(
        ['w1', 'w2', 'w3', 'w4'].map((w) => claim(w, at, { limit: 3 })),
      );
      expect(got.filter((b) => b !== null)).toHaveLength(1);
    }
  });

  it('takes the next board when the best one is in flight', async () => {
    const other = await addBoard('globex');
    await list([1, 2], [want(1), want(2)], T0);
    await list([7], [want(7)], minutes(1), other, [job(7)]);
    const a = await mustClaim('w1', minutes(2));
    const b = await mustClaim('w2', minutes(2));
    expect(a.board.slug).toBe('acme');
    expect(b.board.slug).toBe('globex');
  });

  it('leaves a paused board alone and drops the rows of a retired one', async () => {
    const other = await addBoard('globex');
    await list([1], [want(1)], T0);
    await list([7], [want(7)], minutes(1), other, [job(7)]);
    await tdb.pool.query(
      "UPDATE company_boards SET paused_until = $2, paused_reason = 'bot_check' WHERE id = $1",
      [boardId, minutes(60 * 24).toISOString()],
    );
    const b = await mustClaim('w1', minutes(2));
    expect(b.board.slug).toBe('globex');
    await sys((tx) => commitDetailBatch(tx, b.lease, read(b), minutes(2)));
    // The paused board's row is parked behind the pause: nothing to claim, also hours later.
    expect(await claim('w1', minutes(120))).toBeNull();
    await tdb.pool.query(
      'UPDATE company_boards SET paused_until = NULL, paused_reason = NULL, retired_at = now() WHERE id = $1',
      [boardId],
    );
    expect(await claim('w1', minutes(60 * 25))).toBeNull();
    expect(await queue()).toEqual([]);
  });

  it('a board paused while its batch was read gets the batch back and nothing written', async () => {
    await list([1], [want(1)], T0);
    const b = await mustClaim('w1', T0);
    await tdb.pool.query(
      "UPDATE company_boards SET paused_until = $2, paused_reason = 'bot_check' WHERE id = $1",
      [boardId, minutes(600).toISOString()],
    );
    const out = await sys((tx) => commitDetailBatch(tx, b.lease, read(b), minutes(1)));
    expect(out).toMatchObject({ read: 0, released: 1, boardBlocked: true });
    expect((await jobRow(1))?.pay_min ?? null).toBeNull();
    expect(await queue()).toMatchObject([{ state: 'waiting', leased: false }]);
  });

  it('claims nothing for a held host or a host the caller skips', async () => {
    await list([1], [want(1)], T0);
    const host = 'boards-api.greenhouse.io';
    expect(await claim('w1', T0, { skipHosts: [host] })).toBeNull();
    await tdb.pool.query(
      `INSERT INTO crawl_host_holds (host_key, until, reason, set_by) VALUES ($1, $2, 'hourly_cap', 'test')`,
      [host, minutes(30).toISOString()],
    );
    expect(await claim('w1', minutes(1))).toBeNull();
    expect(await claim('w1', minutes(31))).not.toBeNull();
  });

  it('a changed listing cancels a read in flight; the same listing does not', async () => {
    await list([1, 2], [want(1), want(2)], T0);
    const b = await mustClaim('w1', T0);
    // A sweep of the same listing only may raise the priority.
    await list([], [want(1, 'sweep', { wanted: true })], minutes(1), boardId, []);
    expect((await queue())[0]).toMatchObject({ reason: 'new', priority: 0, leased: true });
    // Posting 2 changes while its detail is being read.
    await list([2], [want(2, 'changed', { listingHash: 'h-2b' })], minutes(1), boardId, [
      { ...job(2, 'Engineer 2, senior'), listingHash: 'h-2b' },
    ]);
    const out = await sys((tx) => commitDetailBatch(tx, b.lease, read(b), minutes(2)));
    expect(out).toMatchObject({ read: 1, superseded: 1 });
    expect((await jobRow(1))?.pay_min).toBe('100000');
    expect((await jobRow(2))?.pay_min ?? null).toBeNull();
    // The new piece of work is still new (it was never read) and waits unleased.
    expect(await queue()).toMatchObject([
      { external_id: 'job-2', state: 'waiting', reason: 'new', leased: false },
    ]);
  });

  it('a lease number is never issued twice, also after the row was read and queued again', async () => {
    await list([1], [want(1)], T0);
    const stale = await mustClaim('w1', T0);
    // Another slot of the same worker id takes it over, reads it, and a sweep queues it again.
    const taken = await mustClaim('w1', minutes(5));
    await sys((tx) => commitDetailBatch(tx, taken.lease, read(taken), minutes(5)));
    await list([], [want(1, 'sweep')], minutes(6), boardId, []);
    const fresh = await mustClaim('w1', minutes(7));
    expect(new Set([stale.lease.seq, taken.lease.seq, fresh.lease.seq]).size).toBe(3);
    const late = await sys((tx) => commitDetailBatch(tx, stale.lease, read(stale, 5), minutes(7)));
    expect(late).toMatchObject({ read: 0, superseded: 1 });
    expect((await jobRow(1))?.pay_min).toBe('100000');
    expect(await sys((tx) => renewDetailLease(tx, stale.lease, 120, minutes(7)))).toBe(false);
    expect(await sys((tx) => renewDetailLease(tx, fresh.lease, 120, minutes(7)))).toBe(true);
  });

  it('a list commit and a detail commit of one board run in either order without a deadlock', async () => {
    const ids = Array.from({ length: 30 }, (_, i) => i + 1);
    for (let round = 0; round < 6; round += 1) {
      const at = minutes(round * 10);
      await list(
        ids,
        ids.map((n) => want(n, 'changed', { listingHash: `r${String(round)}-${String(n)}` })),
        at,
        boardId,
        ids.map((n) => ({ ...job(n), listingHash: `r${String(round)}-${String(n)}` })),
      );
      const b = await mustClaim('w1', at, 30);
      const [lease] = (
        await sys((tx) =>
          claimLeasedBoards(tx, { worker: 'lister', limit: 1, leaseSeconds: 120, now: at }),
        )
      ).map((x) => x.lease);
      if (lease === undefined) throw new Error('board not claimed');
      const next = round + 100;
      const listCommit = withBoardLease(data, lease, request('refresh'), async (tx) => {
        // Reverse order on purpose: the list writes jobs in its own order.
        const jobs = [...ids]
          .reverse()
          .map((n) => ({ ...job(n), listingHash: `r${String(next)}-${String(n)}` }));
        await upsertDiscoveredJobs(tx, { sourceId, boardId, jobs });
        await enqueueDetails(tx, {
          boardId,
          sourceId,
          entries: ids.map((n) =>
            want(n, 'changed', { listingHash: `r${String(next)}-${String(n)}` }),
          ),
          now: at,
        });
        await reconcileBoardListing(tx, boardId, [
          { sourceId, externalIds: ids.map((n) => `job-${String(n)}`) },
        ]);
        await recordLeasedBoardCheck(
          tx,
          lease,
          { status: 'ok', etag: null, next: { intervalS: 3600, dueInS: 1 } },
          at,
        );
      });
      const detailCommit = sys((tx) => commitDetailBatch(tx, b.lease, read(b), at));
      const settled = await Promise.all(
        round % 2 === 0 ? [listCommit, detailCommit] : [detailCommit, listCommit],
      );
      expect(settled).toHaveLength(2);
      // Whichever went first, every posting ends waiting for the newest listing.
      const q = await queue();
      expect(q).toHaveLength(30);
      expect(q.every((r) => r.state === 'waiting' && !r.leased)).toBe(true);
      await tdb.pool.query('UPDATE company_boards SET due_at = NULL, last_checked_at = NULL');
    }
  });
});
