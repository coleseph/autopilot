/**
 * T-821 on real Postgres 16: the posting detail queue. Claim order and one batch per board, the
 * fences of a detail commit (lease number from a sequence, listing hash, board lock), what a
 * changed listing cancels, the final states and what readers then see, and the closure pass.
 */
import type { TermsFlags } from '@autopilot/contracts';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { claimDetailBatch, type DetailBatch } from './crawl-detail-claim.js';
import { commitDetailBatch } from './crawl-detail-commit.js';
import {
  enqueueDetails,
  postingFormState,
  type DetailEnqueue,
  type DetailReason,
} from './crawl-detail.js';
import { ensureJobSources, upsertDiscoveredJobs, type DiscoveredJob } from './discovery.js';
import { lockForRules } from './enrichment.js';
import { reconcileBoardListing } from './job-closure.js';
import { listRulesWaiting } from './processing-stages.js';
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

describe.skipIf(DATABASE_URL === undefined)('T-821 posting detail outcomes (real Postgres)', () => {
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
  const formState = async (n: number) => {
    const id = (await jobRow(n))?.id as string;
    return sys((tx) => postingFormState(tx, id));
  };
  it('a read writes the detail columns, moves the content hash once and removes the row', async () => {
    await list([1], [want(1)], T0);
    const before = await jobRow(1);
    await tdb.pool.query("UPDATE jobs SET enrich_status = 'done'");
    const b = await mustClaim('w1', T0);
    const out = await sys((tx) =>
      commitDetailBatch(
        tx,
        b.lease,
        b.items.map((i) => ({
          jobId: i.jobId,
          kind: 'read' as const,
          columns: { pay: { min: 90_000, max: 120_000, currency: 'USD' } },
          form: {
            ats: 'greenhouse',
            signature: 'api:abc',
            schema: { ats: 'greenhouse', fields: [] },
          },
        })),
        T0,
      ),
    );
    expect(out).toMatchObject({ read: 1 });
    const after = await jobRow(1);
    expect(after).toMatchObject({ pay_min: '90000', version: 2, enrich_status: 'pending' });
    expect(after?.content_hash).not.toBe(before?.content_hash);
    expect(after?.title).toBe('Engineer 1');
    expect(await queue()).toEqual([]);
    expect(await formState(1)).toBe('ready');
    // The same detail again changes nothing: no version bump, no new enrichment.
    await tdb.pool.query("UPDATE jobs SET enrich_status = 'done'");
    await list([], [want(1, 'sweep')], minutes(1), boardId, []);
    const again = await mustClaim('w1', minutes(1));
    await sys((tx) =>
      commitDetailBatch(
        tx,
        again.lease,
        again.items.map((i) => ({
          jobId: i.jobId,
          kind: 'read' as const,
          columns: { pay: { min: 90_000, max: 120_000, currency: 'USD' } },
        })),
        minutes(1),
      ),
    );
    expect(await jobRow(1)).toMatchObject({ version: 2, enrich_status: 'done' });
  });

  it('a posting with no form read yet reads as reading, never as ready (T-821 AC 4)', async () => {
    await list([1, 2], [want(1)], T0);
    expect(await formState(1)).toBe('reading');
    // A system with no form API: no row, no stored form.
    expect(await formState(2)).toBe('on_page');
    const b = await mustClaim('w1', T0);
    await sys((tx) =>
      commitDetailBatch(
        tx,
        b.lease,
        b.items.map((i) => ({
          jobId: i.jobId,
          kind: 'read' as const,
          columns: {},
          form: {
            ats: 'greenhouse',
            signature: 'api:f1',
            schema: { ats: 'greenhouse', fields: [] },
          },
        })),
        T0,
      ),
    );
    expect(await formState(1)).toBe('ready');
    // A sweep of a read posting blocks nothing; a changed listing does.
    await list([], [want(1, 'sweep')], minutes(1), boardId, []);
    expect(await formState(1)).toBe('ready');
    await list([], [want(1, 'changed', { listingHash: 'h-1b' })], minutes(2), boardId, []);
    expect(await formState(1)).toBe('reading');
  });

  it('a changed posting whose detail is given up never falls back to its old form, also when a sweep retries it (T-821 AC 4)', async () => {
    await list([1], [want(1)], T0);
    const first = await mustClaim('w1', T0);
    await sys((tx) =>
      commitDetailBatch(
        tx,
        first.lease,
        first.items.map((i) => ({
          jobId: i.jobId,
          kind: 'read' as const,
          columns: {},
          form: {
            ats: 'greenhouse',
            signature: 'api:old',
            schema: { ats: 'greenhouse', fields: [] },
          },
        })),
        T0,
      ),
    );
    expect(await formState(1)).toBe('ready');
    // The listing changes: new title from the list, detail still to read.
    await list([1], [want(1, 'changed', { listingHash: 'h-1b' })], minutes(1), boardId, [
      { ...job(1, 'Staff engineer'), listingHash: 'h-1b' },
    ]);
    let at = minutes(2);
    for (let i = 0; i < 3; i += 1) {
      const b = await mustClaim('w1', at);
      const out = await sys((tx) =>
        commitDetailBatch(
          tx,
          b.lease,
          [{ jobId: b.items[0]?.jobId as string, kind: 'unreadable' }],
          at,
        ),
      );
      expect(out).toMatchObject(i < 2 ? { unreadable: 1 } : { gaveUp: 1 });
      at = new Date(at.getTime() + 24 * 3600_000);
    }
    expect(await queue()).toMatchObject([{ state: 'given_up', reason: 'changed', leased: false }]);
    expect(await formState(1)).toBe('on_page');
    expect(await claim('w1', at)).toBeNull();
    // A sweep gives it one more try, and keeps the reason: the old form is still not ready.
    await list([], [want(1, 'sweep', { listingHash: 'h-1b' })], at, boardId, []);
    expect(await queue()).toMatchObject([{ state: 'waiting', reason: 'changed' }]);
    expect(await formState(1)).toBe('reading');
    const retry = await mustClaim('w1', at);
    await sys((tx) =>
      commitDetailBatch(
        tx,
        retry.lease,
        [{ jobId: retry.items[0]?.jobId as string, kind: 'unreadable' }],
        at,
      ),
    );
    expect(await queue()).toMatchObject([{ state: 'given_up', reason: 'changed' }]);
    expect(await formState(1)).toBe('on_page');
  });

  it('a 404 keeps a final row, blocks the job, and a sweep tries it again (T-821 AC 4)', async () => {
    await list([1], [want(1)], T0);
    await tdb.pool.query("UPDATE jobs SET enrich_status = 'skipped'");
    const b = await mustClaim('w1', T0);
    const out = await sys((tx) =>
      commitDetailBatch(tx, b.lease, [{ jobId: b.items[0]?.jobId as string, kind: 'gone' }], T0),
    );
    expect(out).toMatchObject({ gone: 1 });
    expect(await queue()).toMatchObject([{ state: 'gone', leased: false }]);
    expect(await formState(1)).toBe('gone');
    // Only a listing closes a job; the final state settles its content instead.
    expect(await jobRow(1)).toMatchObject({ closed: false, enrich_status: 'pending' });
    await list([], [want(1, 'sweep')], minutes(60), boardId, []);
    expect(await queue()).toMatchObject([{ state: 'waiting', reason: 'new' }]);
  });

  it('a call that failed in transit backs off and is never given up; a deferral waits for the host', async () => {
    await list([1], [want(1)], T0);
    let at = T0;
    for (let i = 0; i < 6; i += 1) {
      const b = await mustClaim('w1', at);
      await sys((tx) =>
        commitDetailBatch(
          tx,
          b.lease,
          [{ jobId: b.items[0]?.jobId as string, kind: 'release', failed: true }],
          at,
        ),
      );
      expect(await claim('w1', new Date(at.getTime() + 30_000))).toBeNull();
      at = new Date(at.getTime() + 6 * 3600_000);
    }
    expect(await queue()).toMatchObject([{ state: 'waiting', unreadable_count: 0 }]);
    const b = await mustClaim('w1', at);
    const retryAt = new Date(at.getTime() + 20 * 60_000);
    await sys((tx) =>
      commitDetailBatch(
        tx,
        b.lease,
        [{ jobId: b.items[0]?.jobId as string, kind: 'release', retryAt }],
        at,
      ),
    );
    expect(await claim('w1', new Date(retryAt.getTime() - 1000))).toBeNull();
    expect(await claim('w1', retryAt)).not.toBeNull();
  });

  it('the closure pass holds the detail of a missing job and removes it with a closed one', async () => {
    await list([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], [want(1)], T0);
    await tdb.pool.query(
      "UPDATE jobs SET last_seen_at = now() - interval '1 minute' WHERE external_id = 'job-1'",
    );
    await sys((tx) => reconcileBoardListing(tx, boardId));
    // Counted missing: not asked for now.
    expect(await claim('w1', new Date())).toBeNull();
    await tdb.pool.query(
      "UPDATE jobs SET first_missing_at = now() - interval '7 hours' WHERE external_id = 'job-1'",
    );
    const r = await sys((tx) => reconcileBoardListing(tx, boardId));
    expect(r.closedJobIds).toHaveLength(1);
    expect(await queue()).toEqual([]);
  });

  it("enrichment waits for a new posting's first detail, and stops waiting when the row ends", async () => {
    await list([1, 2], [want(1)], new Date());
    const pending = async () =>
      (await sys(async (tx) => lockForRules(tx, await listRulesWaiting(tx, 10))))
        .map((j) => j.title)
        .sort();
    expect(await pending()).toEqual(['Engineer 2']);
    await tdb.pool.query('UPDATE jobs SET enrich_claimed_at = NULL, enrich_attempts = 0');
    // A day after it was first queued, enrichment goes ahead with what is stored.
    await tdb.pool.query("UPDATE posting_detail_queue SET queued_at = now() - interval '25 hours'");
    expect(await pending()).toEqual(['Engineer 1', 'Engineer 2']);
    await tdb.pool.query('UPDATE jobs SET enrich_claimed_at = NULL, enrich_attempts = 0');
    await tdb.pool.query('UPDATE posting_detail_queue SET queued_at = now()');
    expect(await pending()).toEqual(['Engineer 2']);
    await tdb.pool.query('UPDATE jobs SET enrich_claimed_at = NULL, enrich_attempts = 0');
    const b = await mustClaim('w1', new Date());
    await sys((tx) =>
      commitDetailBatch(tx, b.lease, [{ jobId: b.items[0]?.jobId as string, kind: 'gone' }]),
    );
    expect(await pending()).toEqual(['Engineer 1', 'Engineer 2']);
  });
});
