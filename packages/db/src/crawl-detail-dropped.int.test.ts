/**
 * T-821 on real Postgres 16, what the review of #855 found in the queue's writes: a row dropped
 * unread makes its job forget the listing hash (so a posting that comes back is queued again), an
 * answer whose form cannot be used keeps its pay, and pay that enrichment read from the text
 * survives a detail that states none.
 */
import type { TermsFlags } from '@autopilot/contracts';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { claimDetailBatch, type DetailBatch } from './crawl-detail-claim.js';
import { commitDetailBatch, type DetailResult } from './crawl-detail-commit.js';
import { enqueueDetails, usableFormSchemaId, type DetailEnqueue } from './crawl-detail.js';
import { ensureJobSources, upsertDiscoveredJobs, type DiscoveredJob } from './discovery.js';
import { lockForRules } from './enrichment.js';
import { reconcileBoardListing } from './job-closure.js';
import { createRole } from './job-roles.js';
import { refreshRole } from './role-refresh.js';
import { staleSearchRoles } from './job-search.js';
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
const job = (n: number): DiscoveredJob => ({
  externalId: `job-${String(n)}`,
  canonicalUrl: `https://boards.example/acme/${String(n)}`,
  title: `Engineer ${String(n)}`,
  descriptionText: `Build things, role ${String(n)}`,
  termsFlags: terms,
  listingHash: `h-${String(n)}`,
});
const want = (n: number, reason: DetailEnqueue['reason'] = 'new'): DetailEnqueue => ({
  externalId: `job-${String(n)}`,
  listingHash: `h-${String(n)}`,
  ref: { v: 1, slug: 'acme', id: `job-${String(n)}` },
  reason,
});
const FORM = { ats: 'greenhouse', signature: 'api:f1', schema: { ats: 'greenhouse', fields: [] } };

const T0 = new Date('2027-01-05T10:00:00.000Z');
const hours = (n: number): Date => new Date(T0.getTime() + n * 3600_000);

describe.skipIf(DATABASE_URL === undefined)('T-821 details dropped unread (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: Awaited<ReturnType<typeof loginDataAccess>>;
  let boardId = '';
  let sourceId = '';
  const sys = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
    data.withSystemTx({ scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 6 });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    await tdb.pool.query('DELETE FROM jobs');
    await tdb.pool.query('DELETE FROM company_boards');
    const b = await tdb.pool.query<{ id: string }>(
      "INSERT INTO company_boards (ats, slug, confirmed_via) VALUES ('greenhouse', 'acme', 'import') RETURNING id",
    );
    boardId = b.rows[0]?.id ?? '';
    sourceId = (
      await sys((tx) =>
        ensureJobSources(tx, [{ key: 'fixture_ats', name: 'Fixture', terms, licenceNote: 'test' }]),
      )
    ).get('fixture_ats') as string;
  });

  const list = (ids: readonly number[], wanted: readonly DetailEnqueue[], now: Date) =>
    sys(async (tx) => {
      await upsertDiscoveredJobs(tx, { sourceId, boardId, jobs: ids.map(job) });
      await enqueueDetails(tx, { boardId, sourceId, entries: wanted, now });
    });
  const mustClaim = async (now: Date): Promise<DetailBatch> => {
    const b = await sys((tx) =>
      claimDetailBatch(tx, { lane: 'ats_feed', worker: 'w1', leaseSeconds: 120, limit: 10, now }),
    );
    if (b === null) throw new Error('no batch was claimed');
    return b;
  };
  const commit = (b: DetailBatch, now: Date, result: (jobId: string) => DetailResult) =>
    sys((tx) =>
      commitDetailBatch(
        tx,
        b.lease,
        b.items.map((i) => result(i.jobId)),
        now,
      ),
    );
  const jobRow = async (n: number) => {
    const r = await tx1<{
      id: string;
      listing_hash: string | null;
      pay_min: string | null;
      version: number;
      enrich_status: string;
    }>(
      'SELECT id, listing_hash, pay_min::text, version, enrich_status FROM jobs WHERE external_id = $1',
      [`job-${String(n)}`],
    );
    if (r === undefined) throw new Error('no such job');
    return r;
  };
  const tx1 = async <T extends object>(text: string, args: unknown[]): Promise<T | undefined> =>
    (await tdb.pool.query<T>(text, args)).rows[0];
  const queued = async (): Promise<number> =>
    (await tdb.pool.query('SELECT 1 FROM posting_detail_queue')).rowCount ?? 0;

  it('T-821 AC 4: a closed job whose detail was never read forgets its listing hash; a read one keeps it', async () => {
    const all = Array.from({ length: 12 }, (_, i) => i + 1);
    await list(all, [want(1)], T0);
    await tdb.pool.query(
      `UPDATE jobs SET last_seen_at = now() - interval '1 minute', missing_count = 1,
              first_missing_at = now() - interval '7 hours'
        WHERE external_id IN ('job-1', 'job-2')`,
    );
    const r = await sys((tx) =>
      reconcileBoardListing(tx, boardId, [
        { sourceId, externalIds: all.slice(2).map((n) => `job-${String(n)}`) },
      ]),
    );
    expect(r.closedJobIds).toHaveLength(2);
    expect(await queued()).toBe(0);
    // Job 1 waited for its detail: the next listing must queue it again. Job 2 had none waiting.
    expect((await jobRow(1)).listing_hash).toBeNull();
    expect((await jobRow(2)).listing_hash).toBe('h-2');
  });

  it('T-821 AC 4: the rows of a retired board, and of a job closed during its read, go the same way', async () => {
    await list([1, 2, 3], [want(1), want(2)], T0);
    const b = await mustClaim(T0);
    await tdb.pool.query("UPDATE jobs SET closed_at = now() WHERE external_id = 'job-1'");
    const out = await commit(b, T0, (jobId) => ({ jobId, kind: 'read', columns: {}, form: FORM }));
    expect(out).toMatchObject({ read: 1, superseded: 1 });
    expect((await jobRow(1)).listing_hash).toBeNull();
    expect((await jobRow(2)).listing_hash).toBe('h-2');

    await list([], [want(2, 'sweep'), want(3)], hours(1));
    await tdb.pool.query('UPDATE company_boards SET retired_at = now() WHERE id = $1', [boardId]);
    const none = await sys((tx) =>
      claimDetailBatch(tx, {
        lane: 'ats_feed',
        worker: 'w1',
        leaseSeconds: 120,
        limit: 10,
        now: hours(1),
      }),
    );
    expect(none).toBeNull();
    expect(await queued()).toBe(0);
    expect((await jobRow(2)).listing_hash).toBeNull();
    expect((await jobRow(3)).listing_hash).toBeNull();
  });

  it('an answer whose form cannot be used keeps its pay when the row is given up, and names no usable form', async () => {
    await list([1], [want(1)], T0);
    await commit(await mustClaim(T0), T0, (jobId) => ({
      jobId,
      kind: 'read',
      columns: {},
      form: FORM,
    }));
    const { id } = await jobRow(1);
    expect(await sys((tx) => usableFormSchemaId(tx, id))).not.toBeNull();
    await sys((tx) =>
      enqueueDetails(tx, {
        boardId,
        sourceId,
        entries: [{ ...want(1, 'changed'), listingHash: 'h-1b' }],
        now: hours(1),
      }),
    );
    await tdb.pool.query("UPDATE jobs SET listing_hash = 'h-1b'");
    expect(await sys((tx) => usableFormSchemaId(tx, id))).toBeNull();
    const columns = { pay: { min: 90_000, max: 120_000, currency: 'USD' } };
    for (let i = 0; i < 3; i += 1) {
      const at = hours(2 + i * 24);
      const out = await commit(await mustClaim(at), at, (jobId) => ({
        jobId,
        kind: 'unreadable',
        columns,
      }));
      expect(out).toMatchObject(i < 2 ? { unreadable: 1 } : { gaveUp: 1 });
    }
    expect((await jobRow(1)).pay_min).toBe('90000');
    // The old form stays stored and is not the form of anything done now.
    expect(await sys((tx) => usableFormSchemaId(tx, id))).toBeNull();
  });

  it('pay that enrichment read from the text survives a detail that states none, and is no part of the hash', async () => {
    await list([1, 2], [want(1), want(2)], T0);
    await commit(await mustClaim(T0), T0, (jobId) => ({
      jobId,
      kind: 'read',
      columns: { pay: {} },
    }));
    await tdb.pool.query(
      `UPDATE jobs SET pay_min = 120000, pay_max = 150000, comp_currency = 'USD',
              comp_source = 'text', enrich_status = 'done'`,
    );
    const before = await jobRow(1);
    // A sweep reads job 1 again (still no pay stated); job 2's detail answers 404.
    await list([], [want(1, 'sweep'), want(2, 'sweep')], hours(1));
    const b = await mustClaim(hours(1));
    const gone = (await jobRow(2)).id;
    const out = await commit(b, hours(1), (jobId) =>
      jobId === gone ? { jobId, kind: 'gone' } : { jobId, kind: 'read', columns: { pay: {} } },
    );
    expect(out).toMatchObject({ read: 1, gone: 1 });
    for (const n of [1, 2])
      expect(await jobRow(n)).toMatchObject({
        pay_min: '120000',
        version: before.version,
        enrich_status: 'done',
      });
    // Pay the detail states itself replaces it and counts as a change.
    await list([], [want(1, 'sweep')], hours(2));
    await commit(await mustClaim(hours(2)), hours(2), (jobId) => ({
      jobId,
      kind: 'read',
      columns: { pay: { min: 100_000, max: 110_000, currency: 'USD' } },
    }));
    expect(await jobRow(1)).toMatchObject({
      pay_min: '100000',
      version: before.version + 1,
      enrich_status: 'pending',
    });
  });
  it('T-961: a detail or a list entry that changes a posting marks the change and refreshes its search row; a touch does not', async () => {
    await list([1], [want(1)], T0);
    const { id } = await jobRow(1);
    const role = { reason: 'test', traceId: testTraceOrigin().traceId };
    await sys(async (tx) => {
      const roleId = await createRole(tx, { jobId: id, ...role });
      await tx.execute(sql`UPDATE jobs SET role_id = ${roleId} WHERE id = ${id}`);
      await refreshRole(tx, { roleId, ...role });
    });
    const OLD = '2026-01-01T00:00:00.000Z';
    const age = async () => {
      await tdb.pool.query('UPDATE jobs SET content_changed_at = $1', [OLD]);
      await tdb.pool.query('UPDATE job_search SET refreshed_at = $1', [OLD]);
    };
    const moved = async () => {
      const r = await tx1<{ job: boolean; search: boolean }>(
        `SELECT j.content_changed_at > $1 AS job, s.refreshed_at > $1 AS search
           FROM jobs j JOIN job_search s ON s.role_id = j.role_id WHERE j.id = $2`,
        [OLD, id],
      );
      return r;
    };
    const pay = { pay: { min: 90_000, max: 120_000, currency: 'USD' } };
    await age();
    await commit(await mustClaim(T0), T0, (jobId) => ({ jobId, kind: 'read', columns: pay }));
    expect(await moved()).toEqual({ job: true, search: true });
    expect(await sys((tx) => staleSearchRoles(tx, 10))).toEqual([]);
    // The same detail again is a touch.
    await age();
    await list([], [want(1, 'sweep')], hours(1));
    await commit(await mustClaim(hours(1)), hours(1), (jobId) => ({
      jobId,
      kind: 'read',
      columns: pay,
    }));
    expect(await moved()).toEqual({ job: false, search: false });
    // List mode: the same entry is a touch, a changed entry (here a new title) is a change.
    const listed = (title: string, listingHash: string) =>
      sys((tx) =>
        upsertDiscoveredJobs(tx, {
          sourceId,
          boardId,
          jobs: [{ ...job(1), title, listingHash }],
          detailAdds: ['pay', 'form'],
        }),
      );
    await listed('Engineer 1', 'h-1');
    expect((await moved())?.job).toBe(false);
    await listed('Staff engineer', 'h-1b');
    expect((await moved())?.job).toBe(true);
  });
  it('pay read from the text keeps its mark through the next enrichment, and stated pay takes the mark over', async () => {
    await list([1], [want(1)], T0);
    await commit(await mustClaim(T0), T0, (jobId) => ({
      jobId,
      kind: 'read',
      columns: { pay: {} },
    }));
    const source = async () =>
      (await tx1<{ comp_source: string | null }>('SELECT comp_source FROM jobs', []))?.comp_source;
    const claimed = async () => {
      await tdb.pool.query(
        "UPDATE jobs SET enrich_status = 'pending', enrich_claimed_at = NULL, enrich_attempts = 0",
      );
      const [j] = await sys(async (tx) => lockForRules(tx, await listRulesWaiting(tx, 10)));
      return { compMin: j?.compMin ?? null, compMax: j?.compMax ?? null };
    };
    await tdb.pool.query(
      `UPDATE jobs SET pay_min = 120000, pay_max = 150000, comp_currency = 'USD', comp_source = 'text'`,
    );
    // A changed title queues enrichment again: the text is read again, its old figure is not
    // handed over as pay the posting stated.
    expect(await claimed()).toEqual({ compMin: null, compMax: null });
    // A sweep whose detail has no pay leaves the text pay and its mark.
    await list([], [want(1, 'sweep')], hours(1));
    await commit(await mustClaim(hours(1)), hours(1), (jobId) => ({
      jobId,
      kind: 'read',
      columns: { pay: {} },
    }));
    expect(await jobRow(1)).toMatchObject({ pay_min: '120000' });
    expect(await source()).toBe('text');
    // Pay the detail states is the posting's own: enrichment gets it.
    await list([], [want(1, 'sweep')], hours(2));
    await commit(await mustClaim(hours(2)), hours(2), (jobId) => ({
      jobId,
      kind: 'read',
      columns: { pay: { min: 100_000, max: 110_000, currency: 'USD' } },
    }));
    expect(await source()).toBe('ats');
    expect(await claimed()).toEqual({ compMin: 100_000, compMax: 110_000 });
    // So is pay a list states (a connector whose list carries it).
    await tdb.pool.query("UPDATE jobs SET comp_source = 'text'");
    await sys((tx) =>
      upsertDiscoveredJobs(tx, {
        sourceId,
        boardId,
        jobs: [{ ...job(1), compMin: 95_000, compMax: 105_000, compCurrency: 'USD' }],
      }),
    );
    expect(await source()).toBe('ats');
    // Stated pay that the detail no longer states goes, with its mark.
    await list([], [want(1, 'sweep')], hours(3));
    await commit(await mustClaim(hours(3)), hours(3), (jobId) => ({
      jobId,
      kind: 'read',
      columns: { pay: {} },
    }));
    expect((await jobRow(1)).pay_min).toBeNull();
    expect(await source()).toBeNull();
  });

  it('a board refresh that states no pay leaves pay read from the text, in either upsert mode', async () => {
    const refresh = (over: Partial<DiscoveredJob> = {}, detailAdds?: readonly 'text'[]) =>
      sys((tx) =>
        upsertDiscoveredJobs(tx, {
          sourceId,
          boardId,
          jobs: [{ ...job(1), ...over }],
          ...(detailAdds === undefined ? {} : { detailAdds }),
        }),
      );
    const pay = () =>
      tx1<Record<string, unknown>>(
        'SELECT pay_min, pay_max, comp_min, comp_max, comp_currency, comp_source FROM jobs',
        [],
      );
    const fromText = {
      pay_min: '120000',
      pay_max: '150000',
      comp_min: 120_000,
      comp_max: 150_000,
      comp_currency: 'USD',
      comp_source: 'text',
    };
    await refresh();
    await tdb.pool.query(
      `UPDATE jobs SET pay_min = 120000, pay_max = 150000, comp_min = 120000, comp_max = 150000,
         comp_currency = 'USD', comp_source = 'text'`,
    );
    await refresh();
    expect(await pay()).toEqual(fromText);
    // A changed list entry is written, and it states no pay.
    await refresh({ title: 'Engineer 1, platform', listingHash: 'h-1b' }, ['text']);
    expect(await pay()).toEqual(fromText);
    // New posting text is read again, so the old figure goes.
    await refresh({ descriptionText: 'Another role altogether' });
    expect(await pay()).toMatchObject({ pay_min: null, comp_min: null, comp_currency: null });
  });
});
