/**
 * T-828 D8 (real Postgres): a listing takes over a job whose owner no longer vouches for it, and
 * leaves a job alone that an active board still lists.
 */
import type { TermsFlags } from '@autopilot/contracts';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import { ensureJobSources, markPostingsSeen, upsertDiscoveredJobs } from './discovery.js';
import { markListedPresent, reconcileBoardListing } from './job-closure.js';
import { withSystemTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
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

describe.skipIf(DATABASE_URL === undefined)('T-828 D8 which board owns a job', () => {
  let tdb: TestDatabase;
  let db: Database;
  let sourceId = '';
  let companyA = '';
  let companyB = '';
  const sys = <T>(fn: Parameters<typeof withSystemTx<T>>[2]) =>
    withSystemTx(db, { scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'worker');
    const ids = await sys((tx) =>
      ensureJobSources(tx, [{ key: 'fixture_ats', name: 'F', terms, licenceNote: 'test' }]),
    );
    sourceId = ids.get('fixture_ats') as string;
  });
  afterAll(async () => {
    await tdb.drop();
  });
  beforeEach(async () => {
    await tdb.pool.query('DELETE FROM jobs');
    await tdb.pool.query('DELETE FROM company_boards');
    await tdb.pool.query('DELETE FROM companies');
    companyA = (
      await tdb.pool.query<{ id: string }>(`INSERT INTO companies (name) VALUES ('A') RETURNING id`)
    ).rows[0]?.id as string;
    companyB = (
      await tdb.pool.query<{ id: string }>(`INSERT INTO companies (name) VALUES ('B') RETURNING id`)
    ).rows[0]?.id as string;
  });

  const board = async (slug: string, company: string, host: string) =>
    (
      await tdb.pool.query<{ id: string }>(
        `INSERT INTO company_boards (ats, slug, company_id, crawl_lane, host_key, confirmed_via)
         VALUES ('fixture', $1, $2, CASE WHEN $3 = 'ha' THEN 'ats_feed' ELSE 'job_board' END, $3, 'import') RETURNING id`,
        [slug, company, host],
      )
    ).rows[0]?.id as string;
  const job = (hash = 'h1') => ({
    externalId: 'p1',
    canonicalUrl: 'https://example.com/jobs/p1',
    title: 'Engineer',
    termsFlags: terms,
    listingHash: hash,
  });
  const owner = async () =>
    (
      await tdb.pool.query<{ board_id: string; company_id: string }>(
        `SELECT board_id, company_id FROM jobs WHERE external_id = 'p1'`,
      )
    ).rows[0];
  const upsert = (boardId: string, hash = 'h1') =>
    sys((tx) => upsertDiscoveredJobs(tx, { sourceId, boardId, jobs: [job(hash)] }));
  const seen = (boardId: string, hash = 'h1') =>
    sys((tx) =>
      markPostingsSeen(tx, { sourceId, boardId, seen: [{ externalId: 'p1', listingHash: hash }] }),
    );

  it('an active owner keeps a job that another board lists too', async () => {
    const a = await board('a', companyA, 'ha');
    const b = await board('b', companyB, 'hb');
    await upsert(a);
    await upsert(b);
    await seen(b);
    await sys((tx) => markListedPresent(tx, { sourceId, boardId: b, externalIds: ['p1'] }));
    expect((await owner())?.board_id).toBe(a);
    expect((await owner())?.company_id).toBe(companyA);
  });

  it('a retired owner hands the job to the board that lists it', async () => {
    const a = await board('a', companyA, 'ha');
    const b = await board('b', companyB, 'hb');
    await upsert(a);
    await tdb.pool.query('UPDATE company_boards SET retired_at = now() WHERE id = $1', [a]);
    await upsert(b);
    expect(await owner()).toEqual({ board_id: b, company_id: companyB });
  });

  it('a closed job is taken by the board that lists it again (full upsert and seen)', async () => {
    const a = await board('a', companyA, 'ha');
    const b = await board('b', companyB, 'hb');
    await upsert(a);
    await tdb.pool.query(`UPDATE jobs SET closed_at = now(), closed_reason = 'x'`);
    await seen(b);
    expect((await owner())?.board_id).toBe(b);
    await tdb.pool.query(`UPDATE jobs SET board_id = $1, closed_at = now()`, [a]);
    await upsert(b, 'h2');
    expect((await owner())?.board_id).toBe(b);
  });

  it('a job counted missing is taken (seen and listed present)', async () => {
    const a = await board('a', companyA, 'ha');
    const b = await board('b', companyB, 'hb');
    await upsert(a);
    await tdb.pool.query(`UPDATE jobs SET missing_count = 1, first_missing_at = now()`);
    await seen(b);
    expect((await owner())?.board_id).toBe(b);
    await tdb.pool.query(`UPDATE jobs SET board_id = $1, missing_count = 1`, [a]);
    await sys((tx) => markListedPresent(tx, { sourceId, boardId: b, externalIds: ['p1'] }));
    expect(await owner()).toEqual({ board_id: b, company_id: companyB });
  });

  it('the detail queue row moves with the job, with a new lease number', async () => {
    const a = await board('a', companyA, 'ha');
    const b = await board('b', companyB, 'hb');
    await upsert(a);
    await tdb.pool.query(
      `INSERT INTO posting_detail_queue (job_id, board_id, crawl_lane, host_key, detail_ref,
         listing_hash, reason, priority, queued_at, claim_at, lease_seq, leased_by, lease_until)
       SELECT id, board_id, 'ats_feed', 'ha', '{"v":1}'::jsonb, 'h1', 'new', 1, now(), now(),
              nextval('posting_detail_lease_seq'), 'w1', now() + interval '1 min' FROM jobs`,
    );
    const before = (
      await tdb.pool.query<{ lease_seq: string }>('SELECT lease_seq FROM posting_detail_queue')
    ).rows[0]?.lease_seq as string;
    await tdb.pool.query('UPDATE company_boards SET retired_at = now() WHERE id = $1', [a]);
    await upsert(b, 'h2');
    const q = (
      await tdb.pool.query<{
        board_id: string;
        crawl_lane: string;
        host_key: string;
        lease_seq: string;
        leased_by: string | null;
      }>('SELECT board_id, crawl_lane, host_key, lease_seq, leased_by FROM posting_detail_queue')
    ).rows[0];
    expect(q?.board_id).toBe(b);
    expect(q?.crawl_lane).toBe('job_board');
    expect(q?.host_key).toBe('hb');
    expect(Number(q?.lease_seq)).toBeGreaterThan(Number(before));
    expect(q?.leased_by).toBeNull();
  });

  const userBoard = async (slug: string, company: string, via = 'user') =>
    (
      await tdb.pool.query<{ id: string }>(
        `INSERT INTO company_boards (ats, slug, company_id, crawl_lane, host_key, discovered_via)
         VALUES ('fixture', $1, $2, 'job_board', 'hu', $3) RETURNING id`,
        [slug, company, via],
      )
    ).rows[0]?.id as string;

  it('an unconfirmed board never takes a job from a confirmed one', async () => {
    const a = await board('a', companyA, 'ha');
    const u = await userBoard('u', companyB);
    await upsert(a);
    await tdb.pool.query(`UPDATE jobs SET missing_count = 1, first_missing_at = now()`);
    await seen(u);
    expect(await owner()).toEqual({ board_id: a, company_id: companyA });
    await tdb.pool.query(`UPDATE company_boards SET retired_at = now() WHERE id = $1`, [a]);
    await upsert(u, 'h2');
    expect((await owner())?.board_id).toBe(a);
    await tdb.pool.query(`UPDATE company_boards SET confirmed_via = 'staff' WHERE id = $1`, [u]);
    await upsert(u, 'h3');
    expect((await owner())?.board_id).toBe(u);
  });

  it('a hidden board of any origin never takes a job a confirmed board just missed once', async () => {
    const a = await board('a', companyA, 'ha');
    const h = await userBoard('h', companyB, 'homepage');
    await upsert(a);
    await tdb.pool.query(`UPDATE jobs SET missing_count = 1, first_missing_at = now()`);
    await upsert(h, 'h2');
    await seen(h);
    expect(await owner()).toEqual({ board_id: a, company_id: companyA });
  });

  it('a job that changes company loses its fingerprint and is marked changed', async () => {
    const a = await board('a', companyA, 'ha');
    const b = await board('b', companyB, 'hb');
    await upsert(a);
    await tdb.pool.query(
      `UPDATE jobs SET dedupe_fingerprint = 'fp', content_changed_at = now() - interval '2 days',
              closed_at = now(), closed_reason = 'x'`,
    );
    await seen(b);
    const r = await tdb.pool.query<{ fp: string | null; fresh: boolean }>(
      `SELECT dedupe_fingerprint AS fp, content_changed_at > now() - interval '1 hour' AS fresh FROM jobs`,
    );
    expect(r.rows[0]).toEqual({ fp: null, fresh: true });
  });

  it('A marking a job missing while B lists it unchanged does not close the job', async () => {
    const a = await board('a', companyA, 'ha');
    const b = await board('b', companyB, 'hb');
    await upsert(a);
    await sys((tx) => reconcileBoardListing(tx, a, [{ sourceId, externalIds: [] }]));
    expect(
      (await tdb.pool.query<{ m: number }>('SELECT missing_count AS m FROM jobs')).rows[0]?.m,
    ).toBe(1);
    await seen(b);
    await tdb.pool.query(`UPDATE jobs SET first_missing_at = first_missing_at - interval '3 days'`);
    await sys((tx) => reconcileBoardListing(tx, a, [{ sourceId, externalIds: [] }]));
    const r = await tdb.pool.query<{ closed_at: Date | null; board_id: string }>(
      'SELECT closed_at, board_id FROM jobs',
    );
    expect(r.rows[0]).toEqual({ closed_at: null, board_id: b });
  });
});
