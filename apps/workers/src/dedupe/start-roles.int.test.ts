/**
 * T-865 part 1 on real Postgres (docs/design/T-865.md D2, D3): the narrow count table is written with
 * the search row, follows a scam flag in the same transaction, maps an alias title to its canonical
 * one, and is filled by the sweeper for a role that has a search row and none of its own.
 */
import {
  applyAutoFlag,
  reconcileRoleSearch,
  refreshRoleSearch,
  staleSearchRoles,
  type DataAccess,
  type Tx,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
  clearPostingFlagForTest,
} from '@autopilot/db/testing';
import { currentOrigin } from '@autopilot/observability';
import { originIt } from '@autopilot/observability/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runRoleBackfill } from './role-backfill.js';

const it = originIt(vitestIt);

interface StartRow {
  title_id: string | null;
  level: string | null;
  work_type: string | null;
  refuses_sponsor: boolean;
  needs_us_person: boolean;
  needs_clearance: boolean;
  pay_top_usd: string | null;
  mode: string | null;
  remote_us: boolean;
  in_us: boolean;
  states: string[];
  hidden: boolean;
}

describe.skipIf(DATABASE_URL === undefined)('start_roles (T-865 part 1)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let company: string;
  let board: string;
  let family: string;
  let canonical: string;
  let alias: string;
  const q = <T extends object = Record<string, unknown>>(text: string, args: unknown[] = []) =>
    tdb.pool.query<T>(text, args);
  const id = async (text: string, args: unknown[] = []) =>
    (await q<{ id: string }>(text, args)).rows[0]?.id ?? '';
  const tx = <T>(fn: (t: Tx) => Promise<T>) =>
    data.withSystemTx({ scope: 'discovery', reason: 'test', trace: currentOrigin() }, fn);

  const job = async (o: {
    title: string;
    titleId?: string | null;
    description?: string;
    remoteType?: string;
    seniority?: string;
    payMax?: number;
    currency?: string;
    region?: string | null;
  }) => {
    const jobId = await id(
      `INSERT INTO jobs (company_id, board_id, external_id, title, normalized_title, title_id, location,
                         description_text, remote_type, seniority, comp_max, comp_currency, comp_source,
                         first_seen_at, last_seen_at, posted_at, terms_flags, content_changed_at)
       VALUES ($1, $2, $3, $4, lower($4), $5, 'Austin, TX', $6, $7, $8, $9, $10,
               CASE WHEN $9::int IS NULL THEN NULL ELSE 'ats' END,
               now() - interval '2 days', now(), now() - interval '2 days', $11::jsonb, now())
       RETURNING id`,
      [
        company,
        board,
        randomUUID(),
        o.title,
        o.titleId ?? null,
        o.description ?? 'We build robots.',
        o.remoteType ?? 'onsite',
        o.seniority ?? null,
        o.payMax ?? null,
        o.currency ?? 'USD',
        JSON.stringify(TEST_TERMS_FLAGS),
      ],
    );
    if (o.region !== null) {
      await q(
        `INSERT INTO job_locations (job_id, city, region, country, kind) VALUES ($1, $2, $3, 'US', $4)`,
        [jobId, 'Nowhereville', o.region ?? 'US-TX', o.remoteType ?? 'onsite'],
      );
    }
    return jobId;
  };
  const roleOf = (jobId: string) => id('SELECT role_id AS id FROM jobs WHERE id = $1', [jobId]);
  const start = async (role: string) =>
    (
      await q<StartRow>(
        `SELECT title_id, level, work_type, refuses_sponsor, needs_us_person, needs_clearance,
                pay_top_usd::float8 AS pay_top_usd, mode, remote_us, in_us, states, hidden
           FROM start_roles WHERE role_id = $1`,
        [role],
      )
    ).rows[0];
  const backfill = async () => {
    await runRoleBackfill(data);
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    company = await id(`INSERT INTO companies (name) VALUES ('Acme Robotics') RETURNING id`);
    board = await id(
      `INSERT INTO company_boards (ats, slug, company_id, confirmed_via) VALUES ('greenhouse','acme',$1,'import') RETURNING id`,
      [company],
    );
    family = await id(`INSERT INTO title_families (name) VALUES ('Engineering') RETURNING id`);
    canonical = await id(
      `INSERT INTO title_catalog (title, normalized, family_id, source, synonyms)
       VALUES ('Software Engineer', 'software engineer', $1, 'overlay', '[]') RETURNING id`,
      [family],
    );
    alias = await id(
      `INSERT INTO title_catalog (title, normalized, family_id, source, synonyms)
       VALUES ('Software Developer', 'software developer', $1, 'overlay-alias', '["Software Engineer"]')
       RETURNING id`,
      [family],
    );
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('writes the facts of the role with its search row, and an alias counts as its canonical title', async () => {
    const jobId = await job({
      title: 'Software Developer',
      titleId: alias,
      seniority: 'senior',
      payMax: 150_000,
      description: 'Build things. Visa sponsorship is not available. US citizenship is required.',
    });
    await backfill();
    expect(await start(await roleOf(jobId))).toMatchObject({
      title_id: canonical,
      level: 'senior',
      work_type: null,
      refuses_sponsor: true,
      needs_us_person: true,
      needs_clearance: false,
      pay_top_usd: 150_000,
      mode: 'onsite',
      in_us: true,
      states: ['US-TX'],
      hidden: false,
    });
  });

  it('a non-dollar figure is no pay, and "able to obtain" a clearance is not a clearance', async () => {
    const jobId = await job({
      title: 'Software Engineer',
      titleId: canonical,
      payMax: 90_000,
      currency: 'EUR',
      description: 'You must be able to obtain a security clearance.',
    });
    await backfill();
    expect(await start(await roleOf(jobId))).toMatchObject({
      title_id: canonical,
      pay_top_usd: null,
      needs_clearance: false,
    });
    const held = await job({
      title: 'Software Engineer',
      titleId: canonical,
      description: 'Active Top Secret clearance required.',
    });
    await backfill();
    expect((await start(await roleOf(held)))?.needs_clearance).toBe(true);
  });

  it('a remote role that names no country is remote in the US; a state without a city counts', async () => {
    const jobId = await job({
      title: 'Remote Robot Tester',
      remoteType: 'remote',
      region: 'US-WA',
    });
    await backfill();
    expect(await start(await roleOf(jobId))).toMatchObject({
      mode: 'remote',
      remote_us: true,
      states: ['US-WA'],
    });
  });

  it('T-865 AC 6: a flagged role is hidden in the same transaction, and a cleared one is back', async () => {
    const jobId = await job({ title: 'Flagged Engineer' });
    await backfill();
    const role = await roleOf(jobId);
    expect((await start(role))?.hidden).toBe(false);
    await q(
      `INSERT INTO posting_report_flags (job_id, report_count, flagged_at) VALUES ($1, 1, now())`,
      [jobId],
    );
    expect((await start(role))?.hidden).toBe(true);
    await q(`DELETE FROM posting_report_flags WHERE job_id = $1`, [jobId]);
    expect((await start(role))?.hidden).toBe(false);
    await q(
      `INSERT INTO posting_report_flags (job_id, report_count, auto_signals, auto_flagged_at, auto_content_hash)
       VALUES ($1, 0, ARRAY['payment_request'], now(), 'h')`,
      [jobId],
    );
    // T-961: an automatic flag on the only copy takes the role out of search, so it has no start row.
    expect((await start(role))?.hidden ?? true).toBe(true);
    await q(`UPDATE posting_report_flags SET auto_cleared_at = now() WHERE job_id = $1`, [jobId]);
    await tx((t) => reconcileRoleSearch(t, { limit: 100, traceId: 't' }));
    expect((await start(role))?.hidden).toBe(false);
  });

  it('T-865 AC 6: the real writers move hidden: an automatic flag by the worker, its clear by the migrator-owned definer', async () => {
    const jobId = await job({ title: 'Real Writers' });
    await backfill();
    const role = await roleOf(jobId);
    await tx((t) => applyAutoFlag(t, jobId, 'h1', ['payment_request']));
    expect((await start(role))?.hidden ?? true).toBe(true);
    await clearPostingFlagForTest(tdb.pool, jobId);
    await tx((t) => reconcileRoleSearch(t, { limit: 100, traceId: 't' }));
    expect((await start(role))?.hidden).toBe(false);
  });

  it('T-865 AC 6: a refresh keeps a hidden role hidden, and a closed or duplicate role has no row', async () => {
    const jobId = await job({ title: 'Hidden Then Closed' });
    await backfill();
    const role = await roleOf(jobId);
    await q(
      `INSERT INTO posting_report_flags (job_id, report_count, flagged_at) VALUES ($1, 1, now())`,
      [jobId],
    );
    await q(`UPDATE jobs SET title = 'Hidden Then Closed II' WHERE id = $1`, [jobId]);
    await tx((t) => refreshRoleSearch(t, [role]));
    expect((await start(role))?.hidden).toBe(true);
    await q(`UPDATE job_roles SET open = false WHERE id = $1`, [role]);
    await tx((t) => refreshRoleSearch(t, [role]));
    expect(await start(role)).toBeUndefined();
  });

  it('the sweeper finds a role that has a search row and no start row, and a refresh fills it', async () => {
    const jobId = await job({ title: 'Sweep Me', titleId: canonical });
    await backfill();
    const role = await roleOf(jobId);
    await q(`DELETE FROM start_roles WHERE role_id = $1`, [role]);
    expect(await tx((t) => staleSearchRoles(t, 100))).toContain(role);
    await tx((t) => refreshRoleSearch(t, [role]));
    expect((await start(role))?.title_id).toBe(canonical);
    expect(await tx((t) => staleSearchRoles(t, 100))).not.toContain(role);
  });

  it('a role with 120 places is written', async () => {
    const jobId = await job({ title: 'Many Places', titleId: canonical });
    for (let i = 0; i < 120; i++) {
      const place = await id(
        `INSERT INTO geo_places (name, ascii_name, region, country, lat, lon) VALUES ($1, $1, 'US-TX', 'US', $2, $3) RETURNING id`,
        [`Town${i}`, 30 + i / 100, -97 - i / 100],
      );
      await q(
        `INSERT INTO job_locations (job_id, city, region, country, geo_place_id, kind) VALUES ($1, $2, 'US-TX', 'US', $3, 'onsite')`,
        [jobId, `Town${i}`, place],
      );
    }
    await backfill();
    const found = await q<{ n: number }>(
      `SELECT cardinality(place_ids) AS n FROM start_roles WHERE role_id = $1`,
      [await roleOf(jobId)],
    );
    expect(found.rows[0]?.n).toBe(120);
  });
});
