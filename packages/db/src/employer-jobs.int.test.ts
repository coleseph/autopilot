/**
 * T-968 part 2 (docs/design/T-968.md sections 6 and 8), real Postgres, connected as the deployed
 * employer login shape (__tests__/employer-jobs-world.ts):
 * - test 3 (AC 3): versions are append-only, and an application on v1 still reads v1 after v2;
 * - test 4 (AC 4, database half): no job is `checking` or `listed` without a pay range;
 * - publish: refusals, the cap counted in the database, and the edit rule for a listed job.
 */
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from './client.js';
import { randomUUID } from 'node:crypto';
import { DATABASE_URL } from './__tests__/db.js';
import {
  CHECK_VIOLATION,
  form,
  hashOf,
  publish,
  useJobsWorld,
  type JobsWorld,
} from './__tests__/employer-jobs-world.js';
import { DENIED, ids, rows, stateOf, TRACE } from './__tests__/employer-world.js';
import { withEmployerTx } from './tx.js';

describe.skipIf(DATABASE_URL === undefined)('T-968 employer jobs and forms', () => {
  const world = useJobsWorld();
  let admin: pg.Pool;
  let db: Database;
  let jobA: string;
  let jobB: string;
  let asA1: JobsWorld['asA1'];
  beforeEach(() => {
    ({ admin, db, jobA, jobB, asA1 } = world);
  });

  describe('T-968 AC 3 and AC 4: versions and the pay range', () => {
    it('T-968 AC 3: an application on v1 still reads v1’s questions after v2; versions never change', async () => {
      const v1 = await asA1(async (tx) => publish(tx, jobA, 'Are you authorised to work here?'));
      // A stand-in application stores the version it answered (T-969 adds the foreign key).
      const answeredOn = v1.version_id;
      const v2 = await asA1(async (tx) => publish(tx, jobA, 'Do you need sponsorship?'));
      expect([v1.n, v2.n]).toEqual([1, 2]);
      await asA1(async (tx) => {
        const [job] = await rows<{ live: string; status: string }>(
          tx,
          sql`SELECT live_form_version_id AS live, status FROM employer_jobs WHERE id = ${jobA}`,
        );
        expect(job).toEqual({ live: v2.version_id, status: 'checking' });
        const [old] = await rows<{ label: string }>(
          tx,
          sql`SELECT schema -> 'fields' -> 0 ->> 'label' AS label FROM employer_form_versions WHERE id = ${answeredOn}`,
        );
        expect(old?.label).toBe('Are you authorised to work here?');
      });
      for (const stmt of [
        `UPDATE employer_form_versions SET n = 9 WHERE id = '${v1.version_id}'`,
        `UPDATE employer_form_versions SET schema = '{"ats":"autopilot","source":"native"}' WHERE id = '${v1.version_id}'`,
        `DELETE FROM employer_form_versions WHERE id = '${v1.version_id}'`,
      ])
        await expect(admin.query(stmt), stmt).rejects.toMatchObject({ code: DENIED });
      const audit = await admin.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM employer_audit_events
          WHERE action = 'job.publish' AND subject_id = $1 AND created_at >= $2`,
        [jobA, world.mark],
      );
      expect(audit.rows[0]?.n).toBe(2);
    });

    it('T-968 AC 3: publishing the form that is already live writes no new version', async () => {
      const v1 = await asA1(async (tx) => publish(tx, jobA, 'same'));
      const again = await asA1(async (tx) => publish(tx, jobA, 'same'));
      expect(again).toEqual(v1);
      const n = await admin.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM employer_form_versions WHERE job_id = $1',
        [jobA],
      );
      expect(n.rows[0]?.n).toBe(1);
    });

    it('T-968 AC 4: publishing a job without a pay range is refused by the database', async () => {
      await asA1(async (tx) => {
        await tx.execute(
          sql`UPDATE employer_jobs SET pay_min = NULL, pay_max = NULL, pay_currency = NULL, pay_period = NULL WHERE id = ${jobA}`,
        );
        expect(
          await stateOf(
            tx,
            sql`SELECT * FROM employer_publish_job(${jobA}::uuid, ${JSON.stringify(form('x'))}::jsonb, ${hashOf(form('x'))}, NULL, false, ${TRACE})`,
          ),
        ).toBe(CHECK_VIOLATION);
      });
    });

    it('T-968 AC 4: no job is checking or listed with a null pay range, and a range must be sound', async () => {
      const job = (
        await admin.query<{ id: string }>(
          `INSERT INTO employer_jobs (org_id, title, created_by) VALUES ($1, 'no pay', $2) RETURNING id`,
          [ids.orgA, ids.a1],
        )
      ).rows[0]?.id;
      const v = randomUUID();
      await admin.query(
        `INSERT INTO employer_form_versions (id, job_id, org_id, n, schema, content_hash, certifies, created_by)
         VALUES ($1, $2, $3, 1, '{"ats":"autopilot","source":"native"}', $4, false, $5)`,
        [v, job, ids.orgA, '0'.repeat(64), ids.a1],
      );
      for (const status of ['checking', 'listed'])
        await expect(
          admin.query(
            `UPDATE employer_jobs SET status = $1, live_form_version_id = $2, job_id = $3 WHERE id = $4`,
            [status, v, randomUUID(), job],
          ),
          status,
        ).rejects.toMatchObject({
          code: CHECK_VIOLATION,
          constraint: 'employer_jobs_pay_listed_ck',
        });
      for (const pay of [
        [0, 10, 'USD', 'year'],
        [20, 10, 'USD', 'year'],
        [10, 20, 'usd', 'year'],
        [10, 20, 'USD', 'week'],
        [10, null, 'USD', 'year'],
      ])
        await expect(
          admin.query(
            `UPDATE employer_jobs SET pay_min = $1, pay_max = $2, pay_currency = $3, pay_period = $4 WHERE id = $5`,
            [...pay, job],
          ),
          JSON.stringify(pay),
        ).rejects.toMatchObject({ code: CHECK_VIOLATION });
      const annual = await admin.query<{ lo: string; hi: string }>(
        `UPDATE employer_jobs SET pay_min = 50, pay_max = 60, pay_currency = 'USD', pay_period = 'hour'
          WHERE id = $1 RETURNING pay_min_annual AS lo, pay_max_annual AS hi`,
        [job],
      );
      expect(annual.rows[0]).toEqual({ lo: '104000.00', hi: '124800.00' });
    });
  });

  describe('T-968 publish rules', () => {
    it('T-968 publish: an organisation that is not verified cannot publish', async () => {
      await admin.query(`UPDATE employer_orgs SET verification_status = 'pending' WHERE id = $1`, [
        ids.orgA,
      ]);
      await asA1(async (tx) => {
        expect(
          await stateOf(
            tx,
            sql`SELECT * FROM employer_publish_job(${jobA}::uuid, ${JSON.stringify(form('x'))}::jsonb, ${hashOf(form('x'))}, NULL, false, ${TRACE})`,
          ),
        ).toBe(DENIED);
      });
    });

    it('T-968 publish: a closed job is refused, and a form that is not native is refused', async () => {
      await asA1(async (tx) => {
        expect(
          await stateOf(
            tx,
            sql`SELECT * FROM employer_publish_job(${jobA}::uuid, '{"ats":"greenhouse","source":"api"}', ${'0'.repeat(64)}, NULL, false, ${TRACE})`,
          ),
        ).toBe(CHECK_VIOLATION);
      });
      await asA1(async (tx) => publish(tx, jobA, 'v1'));
      await admin.query(
        `UPDATE employer_jobs SET status = 'closed', closed_at = now() WHERE id = $1`,
        [jobA],
      );
      await asA1(async (tx) => {
        expect(
          await stateOf(
            tx,
            sql`SELECT * FROM employer_publish_job(${jobA}::uuid, ${JSON.stringify(form('v2'))}::jsonb, ${hashOf(form('v2'))}, NULL, false, ${TRACE})`,
          ),
        ).toBe('55000');
      });
    });

    it('T-968 publish: a job held for staff review cannot be republished, and keeps its hold', async () => {
      await asA1(async (tx) => publish(tx, jobA, 'v1'));
      await admin.query(
        `UPDATE employer_jobs SET status = 'held', hold_codes = '{scam_score}' WHERE id = $1`,
        [jobA],
      );
      await asA1(async (tx) => {
        expect(
          await stateOf(
            tx,
            sql`SELECT * FROM employer_publish_job(${jobA}::uuid, ${JSON.stringify(form('v2'))}::jsonb, ${hashOf(form('v2'))}, NULL, false, ${TRACE})`,
          ),
        ).toBe('55000');
        // An edit keeps it held too.
        await tx.execute(sql`UPDATE employer_jobs SET title = 'Reworded' WHERE id = ${jobA}`);
      });
      const job = await admin.query<{ status: string; codes: string[]; n: number }>(
        `SELECT status, hold_codes AS codes,
                (SELECT count(*)::int FROM employer_form_versions v WHERE v.job_id = j.id) AS n
           FROM employer_jobs j WHERE id = $1`,
        [jobA],
      );
      expect(job.rows[0]).toEqual({ status: 'held', codes: ['scam_score'], n: 1 });
    });

    it('T-968 publish: the 21st new version for an organisation within 24 hours is refused, counted in the database', async () => {
      await withEmployerTx(db, { employerUserId: ids.a2, orgId: ids.orgA }, async (tx, role) => {
        expect(role).toBe('recruiter');
        for (let i = 1; i <= 20; i += 1)
          expect((await publish(tx, jobA, `v${String(i)}`)).n).toBe(i);
        expect(
          await stateOf(
            tx,
            sql`SELECT * FROM employer_publish_job(${jobA}::uuid, ${JSON.stringify(form('v21'))}::jsonb, ${hashOf(form('v21'))}, NULL, false, ${TRACE})`,
          ),
        ).toBe('54000');
      });
      // Organisation B has its own count.
      await admin.query(
        `UPDATE employer_jobs SET pay_min = 1, pay_max = 2, pay_currency = 'USD', pay_period = 'hour' WHERE id = $1`,
        [jobB],
      );
      const b = await withEmployerTx(db, { employerUserId: ids.b1, orgId: ids.orgB }, (tx) =>
        publish(tx, jobB, 'b1'),
      );
      expect(b.n).toBe(1);
    });

    it('T-968 publish: an edit of a listed job’s text or pay sends it back to checking; its closing date does not', async () => {
      const v = await asA1(async (tx) => publish(tx, jobA, 'v1', true));
      const certifies = await admin.query<{ c: boolean }>(
        'SELECT certifies AS c FROM employer_form_versions WHERE id = $1',
        [v.version_id],
      );
      expect(certifies.rows[0]?.c).toBe(true);
      await admin.query(
        `UPDATE employer_jobs SET status = 'listed', job_id = $1, checked_at = now(), checked_register_version = 1 WHERE id = $2`,
        [randomUUID(), jobA],
      );
      const state = () =>
        asA1(async (tx) => {
          const [r] = await rows<{ status: string; revision: number }>(
            tx,
            sql`SELECT status, revision FROM employer_jobs WHERE id = ${jobA}`,
          );
          return r;
        });
      const before = await state();
      await asA1(async (tx) =>
        tx.execute(
          sql`UPDATE employer_jobs SET closing_at = now() + interval '30 days' WHERE id = ${jobA}`,
        ),
      );
      expect(await state()).toEqual(before);
      await asA1(async (tx) =>
        tx.execute(sql`UPDATE employer_jobs SET pay_max = 160000 WHERE id = ${jobA}`),
      );
      expect(await state()).toEqual({ status: 'checking', revision: (before?.revision ?? 0) + 1 });
    });
  });
});
