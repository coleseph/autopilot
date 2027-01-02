/**
 * T-961 fix (found by Security): a role whose only open copies are flagged as a scam by the automatic
 * check and not cleared by a reviewer, has no search row, so no search, count or alert shows it. A
 * role with one good copy stays, and a flagged copy is never its main one and lends it nothing.
 */
import {
  hydrateRoles,
  reconcileRoleSearch,
  refreshRoleSearch,
  refreshRolesOfJobs,
  type DataAccess,
  type Tx,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from '@autopilot/db/testing';
import { currentOrigin } from '@autopilot/observability';
import { originIt } from '@autopilot/observability/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runRoleBackfill } from './role-backfill.js';

const it = originIt(vitestIt);

describe.skipIf(DATABASE_URL === undefined)('T-961 search and flagged copies', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let company: string;
  let board: string;
  const q = <T extends object = Record<string, unknown>>(text: string, args: unknown[] = []) =>
    tdb.pool.query<T>(text, args);
  const id = async (text: string, args: unknown[] = []) =>
    (await q<{ id: string }>(text, args)).rows[0]?.id ?? '';
  const tx = <T>(fn: (t: Tx) => Promise<T>) =>
    data.withSystemTx({ scope: 'discovery', reason: 'test', trace: currentOrigin() }, fn);

  const job = (title: string, tier: string) =>
    id(
      `INSERT INTO jobs (company_id, board_id, external_id, title, normalized_title, location,
                         description_text, source_tier, first_seen_at, last_seen_at, terms_flags,
                         content_changed_at)
       VALUES ($1, $2, $3, $4, lower($4), 'Austin, TX', 'We build robots.', $5, now(), now(), $6::jsonb, now())
       RETURNING id`,
      [company, board, randomUUID(), title, tier, JSON.stringify(TEST_TERMS_FLAGS)],
    );
  /** One role with two copies: `a` (the company's own page) and `b` (a job board). */
  const role = async (title: string) => {
    const a = await job(title, 'company_site');
    await runRoleBackfill(data);
    const roleId = await id('SELECT role_id AS id FROM jobs WHERE id = $1', [a]);
    const b = await job(title, 'job_board');
    await q(`UPDATE jobs SET role_id = $1, duplicate_of = $2 WHERE id = $3`, [roleId, a, b]);
    // Each copy names its own country, so what a flagged copy lends shows in `countries`.
    await q(
      `INSERT INTO job_locations (job_id, country, kind) VALUES ($1, 'US', 'onsite'), ($2, 'CA', 'onsite')`,
      [a, b],
    );
    await tx((t) => refreshRoleSearch(t, [roleId]));
    return { roleId, a, b };
  };
  const flag = (jobId: string) =>
    q(`INSERT INTO posting_report_flags (job_id, report_count, flagged_at) VALUES ($1, 3, now())`, [
      jobId,
    ]);
  const autoFlag = (jobId: string) =>
    q(
      `INSERT INTO posting_report_flags (job_id, report_count, auto_flagged_at, auto_signals, auto_content_hash)
       VALUES ($1, 0, now(), ARRAY['payment_request'], 'h')`,
      [jobId],
    );
  const rebuild = (jobId: string) =>
    tx((t) => refreshRolesOfJobs(t, { jobIds: [jobId], reason: 'test', traceId: 't' }));
  const unflag = (jobId: string) =>
    q(`DELETE FROM posting_report_flags WHERE job_id = $1`, [jobId]);
  const row = async (roleId: string) =>
    (
      await q<{ primary_job_id: string; countries: string[] }>(
        `SELECT primary_job_id, countries FROM job_search WHERE role_id = $1`,
        [roleId],
      )
    ).rows[0];
  const counted = async (roleId: string) =>
    (await q(`SELECT 1 FROM start_roles WHERE role_id = $1 AND NOT hidden`, [roleId])).rows.length;
  const reconcile = () => tx((t) => reconcileRoleSearch(t, { limit: 500, traceId: 't' }));

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    company = await id(`INSERT INTO companies (name) VALUES ('Acme Robotics') RETURNING id`);
    board = await id(
      `INSERT INTO company_boards (ats, slug, company_id, confirmed_via) VALUES ('greenhouse','acme',$1,'import') RETURNING id`,
      [company],
    );
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('T-961 flagged AC 1: a role whose only open copies are auto-flagged has no search row or count, and is back when cleared', async () => {
    const r = await role('Both Flagged');
    await autoFlag(r.a);
    await autoFlag(r.b);
    expect(await row(r.roleId)).toBeUndefined();
    expect(await counted(r.roleId)).toBe(0);
    await reconcile();
    expect(await row(r.roleId)).toBeUndefined();
    await q(`UPDATE posting_report_flags SET auto_cleared_at = now() WHERE job_id = $1`, [r.a]);
    await reconcile();
    expect((await row(r.roleId))?.primary_job_id).toBe(r.a);
    // The start count and public pages keep the stricter rule: hidden while any copy is flagged.
    expect(await counted(r.roleId)).toBe(0);
    await q(`UPDATE posting_report_flags SET auto_cleared_at = now() WHERE job_id = $1`, [r.b]);
    await reconcile();
    await tx((t) => refreshRoleSearch(t, [r.roleId]));
    expect(await counted(r.roleId)).toBe(1);
  });

  it('T-961 flagged AC 2: a flagged main copy with a good one open is rebuilt from the good copy, and lends it no place', async () => {
    const r = await role('One Good Copy');
    await autoFlag(r.a);
    await rebuild(r.a);
    const after = await row(r.roleId);
    expect(after?.primary_job_id).toBe(r.b);
    expect(after?.countries).toEqual(['CA']);
    await unflag(r.a);
    await autoFlag(r.b);
    await rebuild(r.b);
    const back = await row(r.roleId);
    expect(back?.primary_job_id).toBe(r.a);
    expect(back?.countries).toEqual(['US']);
  });

  it('T-961 flagged AC 3: a posting that changed after a clear and is flagged again leaves search again', async () => {
    const r = await role('Flagged Again');
    await autoFlag(r.a);
    await autoFlag(r.b);
    await q(`UPDATE posting_report_flags SET auto_cleared_at = now() WHERE job_id IN ($1, $2)`, [
      r.a,
      r.b,
    ]);
    await reconcile();
    expect(await row(r.roleId)).toBeDefined();
    await q(
      `UPDATE posting_report_flags SET auto_cleared_at = NULL, auto_content_hash = 'h2', auto_flagged_at = now()`,
    );
    expect(await row(r.roleId)).toBeUndefined();
  });

  it('T-961 flagged AC 4: three user reports queue a posting for review and leave its search row in place', async () => {
    const r = await role('Reported Only');
    const before = await row(r.roleId);
    await flag(r.a);
    await flag(r.b);
    await reconcile();
    expect(await row(r.roleId)).toEqual(before);
  });

  it("T-961 flagged AC 6: the role page and results list only the good copy's link and place", async () => {
    const r = await role('Links');
    await q(
      `UPDATE jobs SET canonical_url = 'https://x.test/good', location = 'Good City' WHERE id = $1`,
      [r.b],
    );
    await q(
      `UPDATE jobs SET canonical_url = 'https://x.test/scam', location = 'Scam City' WHERE id = $1`,
      [r.a],
    );
    await autoFlag(r.a);
    await rebuild(r.a);
    const view = (await tx((t) => hydrateRoles(t, [r.roleId]))).get(r.roleId);
    expect(view?.postings).toHaveLength(1);
    expect(view?.locations).toContain('Good City');
    expect(JSON.stringify(view)).not.toContain('x.test/scam');
    expect(JSON.stringify(view)).not.toContain('Scam City');
  });

  it('T-961 flagged AC 7: a stand-in main copy on an unconfirmed board gives no row, also after the reconcile', async () => {
    const r = await role('Unconfirmed Stand-in');
    const loose = await id(
      `INSERT INTO company_boards (ats, slug, company_id) VALUES ('greenhouse', $1, $2) RETURNING id`,
      [`loose-${randomUUID().slice(0, 8)}`, company],
    );
    await q(`UPDATE jobs SET board_id = $1 WHERE id = $2`, [loose, r.b]);
    await autoFlag(r.a);
    await rebuild(r.a);
    expect(await row(r.roleId)).toBeUndefined();
    await reconcile();
    expect(await row(r.roleId)).toBeUndefined();
  });
});
