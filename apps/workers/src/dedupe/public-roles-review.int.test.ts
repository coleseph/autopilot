/**
 * T-964 part 1, Security's conditions on the writer (P1 to P3): the tier and the description of a
 * public row come from the same copy, a flag committed while a refresh runs is not overwritten, and a
 * company whose only role is flagged shows no page.
 */
import {
  reconcileRoleSearch,
  refreshRoleSearch,
  writePublicRoles,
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
const CRAWLED = 'Crawled words from a job board copy that must never be shown';

describe.skipIf(DATABASE_URL === undefined)(
  'public projection, security conditions (T-964)',
  () => {
    let tdb: TestDatabase;
    let data: DataAccess;
    const q = <T extends object = Record<string, unknown>>(text: string, args: unknown[] = []) =>
      tdb.pool.query<T>(text, args);
    const id = async (text: string, args: unknown[] = []) =>
      (await q<{ id: string }>(text, args)).rows[0]?.id ?? '';
    const tx = <T>(fn: (t: Tx) => Promise<T>) =>
      data.withSystemTx({ scope: 'discovery', reason: 'test', trace: currentOrigin() }, fn);

    const company = (name: string) =>
      id(`INSERT INTO companies (name) VALUES ($1) RETURNING id`, [name]);
    const board = (companyId: string, slug: string) =>
      id(
        `INSERT INTO company_boards (ats, slug, company_id, confirmed_via) VALUES ('greenhouse',$2,$1,'import') RETURNING id`,
        [companyId, slug],
      );
    const job = (co: string, bd: string, title: string, tier: string, text: string, seen: string) =>
      id(
        `INSERT INTO jobs (company_id, board_id, external_id, title, normalized_title, location,
                         description_text, source_tier, first_seen_at, last_seen_at, terms_flags,
                         content_changed_at)
       VALUES ($1, $2, $3, $4, lower($4), 'Austin, TX', $5, $6, now(), now() - $7::interval, $8::jsonb, now())
       RETURNING id`,
        [co, bd, randomUUID(), title, text, tier, seen, JSON.stringify(TEST_TERMS_FLAGS)],
      );
    const autoFlag = (jobId: string) =>
      q(
        `INSERT INTO posting_report_flags (job_id, report_count, auto_flagged_at, auto_signals, auto_content_hash)
       VALUES ($1, 0, now(), ARRAY['payment_request'], 'h')`,
        [jobId],
      );
    const page = async (role: string) =>
      (
        await q<{ state: string; tier: string | null; description: string | null }>(
          `SELECT state, tier, description FROM public_role_pages WHERE role_id = $1`,
          [role],
        )
      ).rows[0];
    const roleOf = (jobId: string) => id('SELECT role_id AS id FROM jobs WHERE id = $1', [jobId]);

    beforeAll(async () => {
      tdb = await createTestDatabase();
      data = await loginDataAccess(tdb, 'worker', { max: 4 });
    });
    afterAll(async () => {
      await data.close();
      await tdb.drop();
    });

    it('T-964 AC 1: with the main copy flagged, the tier and the text come from the stand-in copy, also after the flag is cleared', async () => {
      const co = await company('Tier Mix Ltd');
      const bd = await board(co, 'tiermix');
      const a = await job(co, bd, 'Mixed Tier Role', 'company_site', 'Main copy text.', '1 hour');
      await runRoleBackfill(data);
      const roleId = await roleOf(a);
      // An employer copy (older) and a job board copy (newest): the stand-in is the newest one.
      const employer = await job(
        co,
        bd,
        'Mixed Tier Role',
        'employer_posted',
        'Employer text.',
        '2 days',
      );
      const crawled = await job(co, bd, 'Mixed Tier Role', 'job_board', CRAWLED, '1 minute');
      for (const copy of [employer, crawled])
        await q(`UPDATE jobs SET role_id = $1, duplicate_of = $2 WHERE id = $3`, [roleId, a, copy]);
      await tx((t) => refreshRoleSearch(t, [roleId]));
      await autoFlag(a);
      await tx((t) => refreshRoleSearch(t, [roleId]));
      // While any copy is flagged the page is gone; what is stored is the stand-in copy's, all of it.
      expect(await page(roleId)).toMatchObject({ state: 'gone', tier: null, description: null });
      const stored = await q(`SELECT tier, description FROM public_roles WHERE role_id = $1`, [
        roleId,
      ]);
      expect(stored.rows).toEqual([{ tier: 'job_board', description: null }]);
      const everything = await q<{ t: string }>(
        `SELECT to_jsonb(r)::text AS t FROM public_roles r`,
      );
      expect(everything.rows.some((r) => r.t.includes(CRAWLED))).toBe(false);
      // The clear shows the stored row at once, before any refresh: it must be safe as stored.
      await q(`UPDATE posting_report_flags SET auto_cleared_at = now() WHERE job_id = $1`, [a]);
      expect(await page(roleId)).toMatchObject({
        state: 'open',
        tier: 'job_board',
        description: null,
      });
      await tx((t) => reconcileRoleSearch(t, { limit: 100, traceId: 't' }));
      // With no copy flagged the employer copy leads again, and its own text goes with its own tier.
      expect(await page(roleId)).toMatchObject({
        state: 'open',
        tier: 'employer_posted',
        description: 'Employer text.',
      });
    });

    it('T-964 AC 2: a flag committed while a refresh runs is not overwritten by the values it read before', async () => {
      const co = await company('Race Ltd');
      const bd = await board(co, 'race');
      const jobId = await job(co, bd, 'Racing Role', 'company_site', 'Text.', '1 hour');
      await runRoleBackfill(data);
      const roleId = await roleOf(jobId);
      expect((await page(roleId))?.state).toBe('open');
      // Another connection flags the job after the refresh has read "not flagged" and before it writes.
      await tx((t) =>
        writePublicRoles(t, [roleId], [], async () => {
          await q(
            `INSERT INTO posting_report_flags (job_id, report_count, flagged_at) VALUES ($1, 3, now())`,
            [jobId],
          );
        }),
      );
      expect(await page(roleId)).toMatchObject({ state: 'gone' });
    });

    it('T-964 AC 2: a company whose only role is flagged shows no page, and it is back when the flag goes', async () => {
      const co = await company('Only Role Inc');
      const bd = await board(co, 'onlyrole');
      const jobId = await job(co, bd, 'The Only Role', 'company_site', 'Text.', '1 hour');
      await runRoleBackfill(data);
      const pages = () => q(`SELECT 1 FROM public_company_pages WHERE company_id = $1`, [co]);
      expect((await pages()).rows).toHaveLength(1);
      await q(
        `INSERT INTO posting_report_flags (job_id, report_count, flagged_at) VALUES ($1, 3, now())`,
        [jobId],
      );
      expect((await pages()).rows).toEqual([]);
      await q(`DELETE FROM posting_report_flags WHERE job_id = $1`, [jobId]);
      expect((await pages()).rows).toHaveLength(1);
    });
  },
);
