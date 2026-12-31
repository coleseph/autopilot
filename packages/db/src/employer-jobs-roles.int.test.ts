/**
 * T-968 test 7 (docs/design/T-968.md section 8), real Postgres, connected as the deployed employer
 * login shape (__tests__/employer-jobs-world.ts): autopilot_listing holds exactly its allowlist and
 * sees only checking and listed jobs and their live versions; the employer role cannot read jobs,
 * form_schemas or the self-ID tables; a viewer cannot write a job; nobody writes another
 * organisation's job or the fields only the definers write.
 */
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from './client.js';
import { randomUUID } from 'node:crypto';
import { asRole, DATABASE_URL, sqlState } from './__tests__/db.js';
import { a3, publish, useJobsWorld, type JobsWorld } from './__tests__/employer-jobs-world.js';
import { DENIED, ids, rows, stateOf, TRACE } from './__tests__/employer-world.js';
import { TABLE_OWNERS } from './table-owners.js';
import { withEmployerTx } from './tx.js';

describe.skipIf(DATABASE_URL === undefined)('T-968 employer job roles', () => {
  const world = useJobsWorld();
  let admin: pg.Pool;
  let db: Database;
  let jobA: string;
  let jobB: string;
  let asA1: JobsWorld['asA1'];
  beforeEach(() => {
    ({ admin, db, jobA, jobB, asA1 } = world);
  });

  describe('T-968 test 7: roles', () => {
    /** Everything autopilot_listing holds on tables: columns per verb. */
    const LISTING_ALLOWLIST = {
      employer_form_versions: {
        SELECT: [
          'certifies',
          'content_hash',
          'id',
          'job_id',
          'n',
          'org_id',
          'schema',
          'self_id_block',
        ],
      },
      employer_jobs: {
        SELECT: [
          'checked_register_version',
          'cleared_codes',
          'cleared_revision',
          'closing_at',
          'description',
          'id',
          'job_id',
          'live_form_version_id',
          'org_id',
          'pay_currency',
          'pay_max',
          'pay_max_annual',
          'pay_min',
          'pay_min_annual',
          'pay_period',
          'place_ids',
          'remote_countries',
          'remote_policy',
          'revision',
          'status',
          'title',
        ],
      },
    };

    it('T-968 test 7: autopilot_listing holds exactly its allowlist: no write on any table, and only its own functions', async () => {
      const res = await admin.query<{ t: string; verb: string; col: string | null }>(
        `SELECT table_name AS t, privilege_type AS verb, NULL::text AS col
           FROM information_schema.role_table_grants
          WHERE grantee IN ('autopilot_listing', 'autopilot_listing_login') AND table_schema = 'public'
         UNION ALL
         SELECT table_name, privilege_type, column_name FROM information_schema.column_privileges
          WHERE grantee IN ('autopilot_listing', 'autopilot_listing_login') AND table_schema = 'public'`,
      );
      const got: Record<string, Record<string, string[]>> = {};
      for (const r of res.rows) {
        expect(r.col, `${r.t} ${r.verb} is a table-wide grant`).not.toBeNull();
        ((got[r.t] ??= {})[r.verb] ??= []).push(r.col ?? '');
      }
      for (const byVerb of Object.values(got))
        for (const cols of Object.values(byVerb)) cols.sort();
      expect(got).toEqual(LISTING_ALLOWLIST);
      const held = await admin.query<{ t: string }>(
        `SELECT c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
            AND (has_table_privilege('autopilot_listing', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
              OR has_any_column_privilege('autopilot_listing', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES'))
          ORDER BY 1`,
      );
      expect(held.rows.map((r) => r.t)).toEqual(Object.keys(LISTING_ALLOWLIST).sort());
      const fns = await admin.query<{ fn: string }>(
        `SELECT p.oid::regprocedure::text AS fn FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public' AND p.prosecdef
            AND has_function_privilege('autopilot_listing', p.oid, 'EXECUTE')`,
      );
      expect(fns.rows.map((r) => r.fn).sort()).toEqual([
        'listing_claim(integer,integer)',
        'listing_close_due(integer,text)',
        'listing_context(uuid)',
        'listing_hold(uuid,integer,uuid,text[],jsonb,text)',
        'listing_name_in_use(uuid,text)',
        'listing_pass(uuid,integer,uuid,integer,text,text,text)',
        'listing_places(uuid)',
        'listing_record_embedding(text,bigint,bigint,text,text,text)',
      ]);
      const members = await admin.query<{ member: string; grp: string }>(
        `SELECT m.rolname AS member, g.rolname AS grp FROM pg_auth_members a
           JOIN pg_roles m ON m.oid = a.member JOIN pg_roles g ON g.oid = a.roleid
          WHERE (m.rolname LIKE 'autopilot\\_listing%' OR g.rolname LIKE 'autopilot\\_listing%')
            AND m.rolname NOT LIKE 't\\_%' ORDER BY 1, 2`,
      );
      expect(members.rows).toEqual([
        { member: 'autopilot_listing_login', grp: 'autopilot_listing' },
      ]);
      const flags = await admin.query<{ r: string; login: boolean; sup: boolean; bypass: boolean }>(
        `SELECT rolname AS r, rolcanlogin AS login, rolsuper AS sup, rolbypassrls AS bypass
           FROM pg_roles WHERE rolname LIKE 'autopilot\\_listing%' ORDER BY 1`,
      );
      expect(flags.rows).toEqual([
        { r: 'autopilot_listing', login: false, sup: false, bypass: false },
        { r: 'autopilot_listing_login', login: true, sup: false, bypass: false },
      ]);
      // Only employer tables: nothing of the candidate, system or shared side.
      for (const t of Object.keys(LISTING_ALLOWLIST))
        expect(TABLE_OWNERS[t]?.side).toBe('employer');
    });

    it('T-968 test 7: the listing role sees only checking and listed jobs and only their live versions', async () => {
      const v1 = await asA1(async (tx) => publish(tx, jobA, 'v1'));
      const v2 = await asA1(async (tx) => publish(tx, jobA, 'v2'));
      const listed = await asRole(admin, 'autopilot_listing', null, async (c) => {
        const jobs = await c.query<{ id: string; status: string }>(
          'SELECT id, status FROM employer_jobs ORDER BY id',
        );
        const versions = await c.query<{ id: string }>('SELECT id FROM employer_form_versions');
        return {
          jobs: jobs.rows,
          versions: versions.rows.map((r) => r.id),
          write: await sqlState(c, `UPDATE employer_jobs SET status = 'listed'`),
          desc: await sqlState(c, 'SELECT created_by FROM employer_jobs'),
          tallies: await sqlState(c, 'SELECT 1 FROM employer_self_id_tallies'),
          members: await sqlState(c, 'SELECT 1 FROM employer_memberships'),
        };
      });
      // B's job is a draft, so it is not visible; only A's live version (v2) is.
      expect(listed.jobs).toEqual([{ id: jobA, status: 'checking' }]);
      expect(listed.versions).toEqual([v2.version_id]);
      expect(listed.versions).not.toContain(v1.version_id);
      expect([listed.write, listed.desc, listed.tallies, listed.members]).toEqual([
        DENIED,
        DENIED,
        DENIED,
        DENIED,
      ]);
    });

    it('T-968 test 7: the employer role cannot read jobs, form_schemas or the self-ID tallies and snapshots', async () => {
      await asA1(async (tx) => {
        for (const t of [
          'jobs',
          'form_schemas',
          'employer_self_id_tallies',
          'employer_self_id_snapshots',
        ])
          expect(await stateOf(tx, sql.raw(`SELECT 1 FROM ${t} LIMIT 1`)), t).toBe(DENIED);
      });
    });

    it('T-968 test 7: a viewer cannot write a job, a form draft or publish (database refusal)', async () => {
      await withEmployerTx(db, { employerUserId: a3, orgId: ids.orgA }, async (tx, role) => {
        expect(role).toBe('viewer');
        expect((await rows(tx, sql`SELECT id FROM employer_jobs`)).length).toBe(1);
        expect(
          await stateOf(
            tx,
            sql`INSERT INTO employer_jobs (org_id, title, created_by) VALUES (${ids.orgA}, 'x', ${a3})`,
          ),
        ).toBe(DENIED);
        const upd = await tx.execute(sql`UPDATE employer_jobs SET title = 'x' WHERE id = ${jobA}`);
        expect(upd.rowCount).toBe(0);
        expect(
          await stateOf(
            tx,
            sql`INSERT INTO employer_form_drafts (job_id, org_id, draft, updated_by)
                VALUES (${jobA}, ${ids.orgA}, '{}', ${a3})`,
          ),
        ).toBe(DENIED);
        expect(
          await stateOf(
            tx,
            sql`SELECT * FROM employer_publish_job(${jobA}::uuid, '{"ats":"autopilot","source":"native"}', ${'0'.repeat(64)}, NULL, false, ${TRACE})`,
          ),
        ).toBe(DENIED);
      });
    });

    it('T-968 test 7: the employer cannot set status, the live form, the listed job id or the hold codes', async () => {
      await asA1(async (tx) => {
        for (const set of [
          `status = 'listed'`,
          `live_form_version_id = NULL`,
          `job_id = '${randomUUID()}'`,
          `hold_codes = '{x}'`,
          `revision = 9`,
        ])
          expect(await stateOf(tx, sql.raw(`UPDATE employer_jobs SET ${set}`)), set).toBe(DENIED);
        expect(
          await stateOf(
            tx,
            sql`INSERT INTO employer_form_versions (job_id, org_id, n, schema, content_hash, certifies, created_by)
                VALUES (${jobA}, ${ids.orgA}, 1, '{"ats":"autopilot","source":"native"}', ${'0'.repeat(64)}, false, ${ids.a1})`,
          ),
        ).toBe(DENIED);
      });
    });

    it('T-968 test 7: a member of A reads and writes nothing of B’s jobs', async () => {
      await asA1(async (tx) => {
        expect(await rows(tx, sql`SELECT id FROM employer_jobs WHERE id = ${jobB}`)).toEqual([]);
        const upd = await tx.execute(sql`UPDATE employer_jobs SET title = 'x' WHERE id = ${jobB}`);
        expect(upd.rowCount).toBe(0);
        expect(
          await stateOf(
            tx,
            sql`INSERT INTO employer_jobs (org_id, title, created_by) VALUES (${ids.orgB}, 'x', ${ids.a1})`,
          ),
        ).toBe(DENIED);
        expect(
          await stateOf(
            tx,
            sql`SELECT * FROM employer_publish_job(${jobB}::uuid, '{}', ${'0'.repeat(64)}, NULL, false, ${TRACE})`,
          ),
        ).toBe('P0002');
      });
    });
  });
});
