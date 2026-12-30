/**
 * T-961 part 2 on real Postgres: one search row per open role, kept by the writers (D4). A closed
 * job leaves it in the same transaction (AC 3), a crawl touch rewrites nothing, and the reconcile
 * job repairs what a writer missed.
 */
import {
  backfillRolesBatch,
  reconcileBoardListing,
  refreshRolesAfterListing,
  refreshRolesOfJobs,
  refreshRoleSearch,
  type DataAccess,
  type Tx,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { currentOrigin } from '@autopilot/observability';
import { originIt } from '@autopilot/observability/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runRoleBackfill } from './role-backfill.js';
import { runSearchReconcile } from './search-reconcile.js';

const it = originIt(vitestIt);

describe.skipIf(DATABASE_URL === undefined)('job search rows (T-961 part 2)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let company: string;
  let ownBoard: string;
  let aggregatorBoard: string;
  const q = <T extends object = Record<string, unknown>>(text: string, args: unknown[] = []) =>
    tdb.pool.query<T>(text, args);
  const id = async (text: string, args: unknown[] = []) =>
    (await q<{ id: string }>(text, args)).rows[0]?.id ?? '';

  const tx = <T>(fn: (t: Tx) => Promise<T>) =>
    data.withSystemTx({ scope: 'discovery', reason: 'test', trace: currentOrigin() }, fn);

  const job = async (o: {
    title: string;
    board?: string;
    description?: string;
    duplicateOf?: string;
  }) =>
    id(
      `INSERT INTO jobs (company_id, board_id, external_id, title, normalized_title, location,
                         description_text, remote_type, comp_min, comp_max, comp_currency,
                         comp_period, comp_source, first_seen_at, last_seen_at, posted_at,
                         terms_flags, duplicate_of, content_changed_at)
       VALUES ($1, $2, $3, $4, lower($4), 'Austin, TX', $5, 'onsite', 50, 60, 'USD', 'hour', 'ats',
               now() - interval '2 days', now(), now() - interval '2 days', $6::jsonb, $7, now())
       RETURNING id`,
      [
        company,
        o.board ?? ownBoard,
        randomUUID(),
        o.title,
        o.description ?? 'We build robots. Visa sponsorship available.',
        JSON.stringify(TEST_TERMS_FLAGS),
        o.duplicateOf ?? null,
      ],
    );
  const roleOf = (jobId: string) => id('SELECT role_id AS id FROM jobs WHERE id = $1', [jobId]);
  const row = async (role: string) =>
    (
      await q<{
        doc: string;
        pay_min_annual: number;
        pay_max_annual: number;
        sponsorship: string;
        source_tiers: string[];
        content_hash: string;
        indexed_seq: string;
        last_seen_at: Date;
        refreshed_at: Date;
      }>('SELECT *, doc::text FROM job_search WHERE role_id = $1', [role])
    ).rows[0];
  const backfill = async () => {
    await runRoleBackfill(data);
  };
  const refresh = (jobIds: string[]) =>
    tx((t) => refreshRolesOfJobs(t, { jobIds, reason: 'test', traceId: currentOrigin().traceId }));

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    company = await id(`INSERT INTO companies (name) VALUES ('Acme Robotics') RETURNING id`);
    ownBoard = await id(
      `INSERT INTO company_boards (ats, slug, company_id) VALUES ('greenhouse','acme',$1) RETURNING id`,
      [company],
    );
    aggregatorBoard = await id(
      `INSERT INTO company_boards (ats, slug, company_id) VALUES ('the_muse','muse',$1) RETURNING id`,
      [company],
    );
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('holds the primary copy’s text and pay, and every copy’s sources', async () => {
    const own = await job({ title: 'Robot Engineer' });
    await job({ title: 'Robot Engineer', board: aggregatorBoard, duplicateOf: own });
    await backfill();
    const found = await row(await roleOf(own));
    expect(found).toMatchObject({
      pay_min_annual: 104_000,
      pay_max_annual: 124_800,
      sponsorship: 'stated_yes',
      source_tiers: ['company_site', 'job_board'],
    });
    expect(found?.doc).toContain("'robot':");
  });

  it('a crawl touch rewrites nothing and keeps the paging position', async () => {
    const own = await job({ title: 'Touch Tester' });
    await backfill();
    const role = await roleOf(own);
    const before = await row(role);
    await q(`UPDATE jobs SET last_seen_at = now() + interval '1 hour' WHERE id = $1`, [own]);
    expect(await tx((t) => refreshRoleSearch(t, [role]))).toBe(0);
    const after = await row(role);
    expect(after?.content_hash).toBe(before?.content_hash);
    expect(after?.indexed_seq).toBe(before?.indexed_seq);
    expect(after?.last_seen_at.getTime()).toBeGreaterThan(before?.last_seen_at.getTime() ?? 0);

    await q(`UPDATE jobs SET title = 'Touch Tester II' WHERE id = $1`, [own]);
    expect(await tx((t) => refreshRoleSearch(t, [role]))).toBe(1);
    expect((await row(role))?.indexed_seq).toBe(before?.indexed_seq);
  });

  /** Two complete listings without the job, six hours apart, as the crawl runs them. */
  const closeByListing = async (jobId: string) => {
    await q(
      `UPDATE jobs SET missing_count = 1, first_missing_at = now() - interval '7 hours',
                       last_seen_at = now() - interval '7 hours' WHERE id = $1`,
      [jobId],
    );
    await tx(async (t) => {
      const { closedJobIds } = await reconcileBoardListing(t, ownBoard);
      await refreshRolesAfterListing(t, {
        boardId: ownBoard,
        closedJobIds,
        traceId: currentOrigin().traceId,
      });
    });
  };

  it('T-961 AC 3: a job closed by the listing leaves search in the same transaction', async () => {
    const own = await job({ title: 'Closing Engineer' });
    const copy = await job({
      title: 'Closing Engineer',
      board: aggregatorBoard,
      duplicateOf: own,
    });
    await backfill();
    const role = await roleOf(own);
    expect(await row(role)).toBeDefined();
    await closeByListing(own);
    // The aggregator copy is still open; the company's own copy closed, so the role is gone.
    expect(await row(role)).toBeUndefined();
    expect((await q('SELECT closed_at FROM jobs WHERE id = $1', [copy])).rows[0]).toEqual({
      closed_at: null,
    });
    const open = await q<{ open: boolean }>('SELECT open FROM job_roles WHERE id = $1', [role]);
    expect(open.rows[0]?.open).toBe(false);
  });

  it('T-961 AC 3: the reconcile job repairs a writer that forgot the refresh', async () => {
    const own = await job({ title: 'Forgotten Engineer' });
    await backfill();
    const role = await roleOf(own);
    await runSearchReconcile(data);
    expect(await runSearchReconcile(data)).toBe(0);
    // A change with no refresh call, as a writer missing its call would leave it.
    await q(
      `UPDATE jobs SET title = 'Forgotten Engineer II', content_changed_at = now() + interval '1 second'
       WHERE id = $1`,
      [own],
    );
    expect(await runSearchReconcile(data)).toBe(1);
    expect((await row(role))?.doc).toContain("'ii':");

    await q('UPDATE jobs SET closed_at = now() WHERE id = $1', [own]);
    await q(`UPDATE jobs SET content_changed_at = now() + interval '2 seconds' WHERE id = $1`, [
      own,
    ]);
    expect(await runSearchReconcile(data)).toBe(1);
    expect(await row(role)).toBeUndefined();
  });

  it('the backfill batch makes the row, and an unknown role or no job changes nothing', async () => {
    const own = await job({ title: 'Backfilled Engineer' });
    await tx((t) => backfillRolesBatch(t, { limit: 10, traceId: currentOrigin().traceId }));
    expect(await row(await roleOf(own))).toBeDefined();
    expect(await tx((t) => refreshRoleSearch(t, [randomUUID()]))).toBe(0);
    await refresh([]);
  });
});
