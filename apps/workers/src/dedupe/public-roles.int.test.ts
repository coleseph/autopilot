/**
 * T-964 part 1 on real Postgres (docs/design/T-964.md D1 to D3): the public projection is written with
 * the search row, never holds a crawled description, follows a scam flag in the same transaction, keeps
 * a closed role as closed and a merged one as moved, and a taken-down role or company drops out of the
 * views. The role that reads the views is tested in packages/db/src/public-role.int.test.ts.
 */
import { refreshRoleSearch, type DataAccess, type Tx } from '@autopilot/db';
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

const it = originIt(vitestIt);
const CANARY = 'Zyxwvut quokka harmonics are required for this role';

interface PageRow {
  state: string;
  title: string | null;
  tier: string | null;
  description: string | null;
  summary: string | null;
  skills: string[] | null;
  postings: { url: string | null }[] | null;
  moved_to: string | null;
  closed_at: string | null;
}

describe.skipIf(DATABASE_URL === undefined)('public projection (T-964 part 1)', () => {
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

  const job = async (title: string, over: { description?: string; board?: string } = {}) =>
    id(
      `INSERT INTO jobs (company_id, board_id, external_id, title, normalized_title, location,
                         description_text, remote_type, comp_max, comp_currency, comp_source,
                         canonical_url, first_seen_at, last_seen_at, posted_at, terms_flags,
                         content_changed_at)
       VALUES ($1, $2, $3, $4, lower($4), 'Austin, TX', $5, 'hybrid', 150000, 'USD', 'ats',
               'https://boards.greenhouse.io/acme/jobs/1', now() - interval '2 days', now(),
               now() - interval '2 days', $6::jsonb, now())
       RETURNING id`,
      [
        company,
        over.board ?? board,
        randomUUID(),
        title,
        over.description ?? 'We build robots.',
        JSON.stringify(TEST_TERMS_FLAGS),
      ],
    );
  const roleOf = (jobId: string) => id('SELECT role_id AS id FROM jobs WHERE id = $1', [jobId]);
  const page = async (role: string) =>
    (
      await q<PageRow>(
        `SELECT state, title, tier, description, summary, skills, postings, moved_to, closed_at::text
           FROM public_role_pages WHERE role_id = $1`,
        [role],
      )
    ).rows[0];
  const refresh = async (role: string) => {
    await tx((t) => refreshRoleSearch(t, [role]));
  };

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

  it('T-964 AC 1: a crawled description never reaches the projection, the views or the summary', async () => {
    const description = `${CANARY}. ${'Our team builds and ships robots every day. '.repeat(60)}`;
    const jobId = await job('Robotics Engineer', { description });
    await q(
      `INSERT INTO job_requirements (job_id, kind, text, route) VALUES ($1, 'skill', 'Python', 'rules'), ($1, 'skill', $2, 'rules')`,
      [jobId, `You must have ${CANARY.toLowerCase()} and five years of experience.`],
    );
    await runRoleBackfill(data);
    const role = await roleOf(jobId);
    const row = await page(role);
    expect(row).toMatchObject({ state: 'open', title: 'Robotics Engineer', description: null });
    expect(row?.summary).toContain('Acme Robotics is hiring');
    expect(row?.skills).toEqual(['Python']);
    const everything = await q<{ t: string }>(
      `SELECT (to_jsonb(r))::text AS t FROM public_roles r WHERE role_id = $1
       UNION ALL SELECT to_jsonb(p)::text FROM public_role_pages p WHERE role_id = $1
       UNION ALL SELECT to_jsonb(c)::text FROM public_company_roles c WHERE role_id = $1`,
      [role],
    );
    for (const { t } of everything.rows) {
      expect(t.toLowerCase()).not.toContain('quokka');
      expect(t).not.toContain('Our team builds');
    }
  });

  it('T-964 AC 1: the table refuses a description on a crawled tier, and an employer copy shows it', async () => {
    const jobId = await job('Employer Written Role', { description: 'Written by the employer.' });
    await runRoleBackfill(data);
    const role = await roleOf(jobId);
    await expect(
      q(`UPDATE public_roles SET description = 'x' WHERE role_id = $1`, [role]),
    ).rejects.toThrow(/public_roles_description_tier_ck/u);
    await q(
      `UPDATE jobs SET source_tier = 'employer_posted', content_changed_at = now() WHERE id = $1`,
      [jobId],
    );
    await refresh(role);
    expect(await page(role)).toMatchObject({
      tier: 'employer_posted',
      description: 'Written by the employer.',
    });
  });

  it('T-964 AC 5: a role on a board nobody confirmed has no public row, and neither does a company with no public role', async () => {
    const mine = await id(`INSERT INTO companies (name) VALUES ('Added By One User') RETURNING id`);
    const unconfirmed = await id(
      `INSERT INTO company_boards (ats, slug, company_id) VALUES ('greenhouse','mine',$1) RETURNING id`,
      [mine],
    );
    const jobId = await id(
      `INSERT INTO jobs (company_id, board_id, external_id, title, normalized_title, location, description_text,
                         first_seen_at, last_seen_at, terms_flags, content_changed_at)
       VALUES ($1, $2, $3, 'Secret Role', 'secret role', 'Austin, TX', 'x', now(), now(), $4::jsonb, now())
       RETURNING id`,
      [mine, unconfirmed, randomUUID(), JSON.stringify(TEST_TERMS_FLAGS)],
    );
    await runRoleBackfill(data);
    const role = await roleOf(jobId);
    expect(await page(role)).toBeUndefined();
    const companies = await q(`SELECT 1 FROM public_company_pages WHERE company_id = $1`, [mine]);
    expect(companies.rows).toEqual([]);
  });

  it('T-964 AC 2: a scam flag hides the role in the same transaction, and a clear brings it back', async () => {
    const jobId = await job('Flag Me');
    await runRoleBackfill(data);
    const role = await roleOf(jobId);
    expect((await page(role))?.state).toBe('open');
    await q(
      `INSERT INTO posting_report_flags (job_id, report_count, flagged_at) VALUES ($1, 1, now())`,
      [jobId],
    );
    expect(await page(role)).toMatchObject({ state: 'gone', title: null, summary: null });
    expect((await q(`SELECT 1 FROM public_company_roles WHERE role_id = $1`, [role])).rows).toEqual(
      [],
    );
    await q(`DELETE FROM posting_report_flags WHERE job_id = $1`, [jobId]);
    expect((await page(role))?.state).toBe('open');
  });

  it('T-964 AC 4: a closed role keeps a closed page with no posting change, and a merged one points at its survivor', async () => {
    const closing = await job('Closing Role');
    const survivor = await job('Survivor Role');
    const merged = await job('Merged Role');
    await runRoleBackfill(data);
    const [closeRole, survivorRole, mergedRole] = [
      await roleOf(closing),
      await roleOf(survivor),
      await roleOf(merged),
    ];
    await q(`UPDATE job_roles SET open = false WHERE id = $1`, [closeRole]);
    await q(`UPDATE job_roles SET open = false, merged_into = $2 WHERE id = $1`, [
      mergedRole,
      survivorRole,
    ]);
    await tx((t) => refreshRoleSearch(t, [closeRole, mergedRole]));
    const closed = await page(closeRole);
    expect(closed).toMatchObject({ state: 'closed', title: 'Closing Role' });
    expect(closed?.closed_at).not.toBeNull();
    expect(await page(mergedRole)).toMatchObject({
      state: 'moved',
      moved_to: survivorRole,
      title: null,
    });
  });

  it('T-964 AC 3: a taken-down role or company leaves the views, and a lift brings it back on refresh', async () => {
    const jobId = await job('Takedown Role');
    await runRoleBackfill(data);
    const role = await roleOf(jobId);
    const staff = randomUUID();
    const down = await id(
      `INSERT INTO public_takedowns (subject_kind, subject_id, reason, requested_via, created_by)
       VALUES ('role', $1, 'legal', 'staff', $2) RETURNING id`,
      [role, staff],
    );
    await refresh(role);
    expect((await page(role))?.state).toBe('gone');
    await q(`UPDATE public_takedowns SET lifted_at = now(), lifted_by = $2 WHERE id = $1`, [
      down,
      staff,
    ]);
    await refresh(role);
    expect((await page(role))?.state).toBe('open');
    await q(
      `INSERT INTO public_takedowns (subject_kind, subject_id, reason, requested_via, created_by)
       VALUES ('company', $1, 'employer_request', 'email', $2)`,
      [company, staff],
    );
    await refresh(role);
    expect((await page(role))?.state).toBe('gone');
    expect(
      (await q(`SELECT 1 FROM public_company_pages WHERE company_id = $1`, [company])).rows,
    ).toEqual([]);
  });
});
