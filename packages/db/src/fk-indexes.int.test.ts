/**
 * T-806 (F-30..F-32), real Postgres 16: every foreign key has an index that starts with its
 * columns, unless it is listed here with a reason; the worker and privacy logins carry a statement
 * timeout; the app role cannot read companies.added_by_user_id.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';
import * as schema from './schema/index.js';
import { findSchemaDrift } from './schema-drift.js';

/**
 * Foreign keys left without their own index on purpose. The parent is a reference table the
 * product never deletes from (so no delete-time scan) and the child is never looked up by it.
 */
export const UNINDEXED_FK_ALLOWLIST: Readonly<Record<string, string>> = {
  'title_family_question_packs.intent_id': 'question_intents is a reference catalog, never deleted',
  'profile_answer_overrides.intent_id': 'question_intents is a reference catalog, never deleted',
  'answers.intent_id': 'question_intents is a reference catalog, never deleted',
  'question_observations.intent_id': 'question_intents is a reference catalog, never deleted',
  'field_mappings.intent_id': 'question_intents is a reference catalog, never deleted',
  'profile_titles.seniority_level_id': 'seniority_levels is a reference catalog, never deleted',
  'outcome_facts.title_family_id': 'title_families is a reference catalog, never deleted',
  'support_access_grants.staff_user_id': 'staff_users holds a handful of rows',
  'staff_enrolments.staff_user_id': 'staff_users holds a handful of rows',
  'staff_enrolments.issued_by': 'staff_users holds a handful of rows',
};

/** Foreign keys whose child column is served by a partial index (`col IS NOT NULL`), which the planner can use for them. */
const PARTIAL_COVERED = new Set(['jobs.duplicate_of', 'jobs.enrich_batch_id']);

describe.skipIf(DATABASE_URL === undefined)('T-806 database catalog checks', () => {
  let tdb: TestDatabase;
  beforeAll(async () => {
    tdb = await createTestDatabase();
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('T-806 AC 1: every foreign key has a covering index or an allow-list reason', async () => {
    const r = await tdb.pool.query<{ fk: string }>(`
      SELECT c.conrelid::regclass::text || '.' || string_agg(a.attname, ',' ORDER BY k.ord) AS fk
        FROM pg_constraint c
        CROSS JOIN LATERAL unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
       WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace
         AND NOT EXISTS (
           SELECT 1 FROM pg_index i
            WHERE i.indrelid = c.conrelid AND i.indisvalid AND i.indpred IS NULL
              AND (i.indkey::int2[])[0:cardinality(c.conkey) - 1] = c.conkey)
       GROUP BY c.conrelid, c.oid`);
    const unindexed = r.rows.map((x) => x.fk);
    const missing = unindexed.filter(
      (fk) => !(fk in UNINDEXED_FK_ALLOWLIST) && !PARTIAL_COVERED.has(fk),
    );
    expect(
      missing,
      `add an index for each, or list it in UNINDEXED_FK_ALLOWLIST with a reason`,
    ).toEqual([]);
    // The list stays honest: an entry whose foreign key is now indexed (or gone) must be removed.
    const stale = Object.keys(UNINDEXED_FK_ALLOWLIST).filter((fk) => !unindexed.includes(fk));
    expect(stale).toEqual([]);
    for (const reason of Object.values(UNINDEXED_FK_ALLOWLIST))
      expect(reason.length).toBeGreaterThan(10);
  });

  it('T-806 AC 5: the migration only adds (indexes, role settings, a grant) and the new indexes are in the schema the drift test reads', async () => {
    const dir = new URL('../migrations/', import.meta.url);
    const file = readdirSync(dir).find((f) => f.endsWith('_t806_fk_indexes_grants.sql'));
    expect(file).toBeDefined();
    const sql = readFileSync(new URL(file ?? '', dir), 'utf8')
      .split('\n')
      .filter((l) => !l.trim().startsWith('--'))
      .join('\n');
    expect(sql).not.toMatch(/\bDROP\s+(TABLE|COLUMN|INDEX|CONSTRAINT)\b/iu);
    expect(sql).not.toMatch(/\bALTER\s+TABLE\b/iu);
    expect(sql.match(/CREATE INDEX IF NOT EXISTS/gu)?.length ?? 0).toBeGreaterThanOrEqual(40);
    expect(await findSchemaDrift(tdb.pool, schema)).toEqual([]);
  });

  it('the partial-index exemption holds: its predicate is exactly "column is not null"', async () => {
    for (const fk of PARTIAL_COVERED) {
      const column = fk.slice('jobs.'.length);
      const r = await tdb.pool.query<{ def: string }>(
        `SELECT pg_get_expr(i.indpred, i.indrelid) AS def FROM pg_index i
          WHERE i.indrelid = 'jobs'::regclass AND i.indpred IS NOT NULL
            AND (i.indkey::int2[])[0] = (SELECT attnum FROM pg_attribute WHERE attrelid = 'jobs'::regclass AND attname = $1)`,
        [column],
      );
      expect(r.rows.map((x) => x.def)).toContain(`(${column} IS NOT NULL)`);
    }
  });

  it('the worker and privacy logins have a statement timeout, the app login keeps its own', async () => {
    const r = await tdb.pool.query<{ rolname: string; cfg: string[] | null }>(
      `SELECT rolname, rolconfig AS cfg FROM pg_roles WHERE rolname = ANY($1)`,
      [['autopilot_worker_login', 'autopilot_privacy_login', 'autopilot_app_login']],
    );
    const timeout = (name: string): string | undefined =>
      r.rows
        .find((x) => x.rolname === name)
        ?.cfg?.find((c) => c.startsWith('statement_timeout='))
        ?.split('=')[1];
    expect(timeout('autopilot_worker_login')).toBe('600s');
    expect(timeout('autopilot_privacy_login')).toBe('600s');
    expect(timeout('autopilot_app_login')).toBe('30s');
  });

  it('T-806 AC 4: autopilot_app cannot read companies.added_by_user_id but reads the other columns', async () => {
    const app = await tdb.loginUrl('app');
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: app, max: 1 });
    try {
      await expect(pool.query('SELECT added_by_user_id FROM companies')).rejects.toMatchObject({
        code: '42501',
      });
      await expect(pool.query('SELECT * FROM companies')).rejects.toMatchObject({ code: '42501' });
      await expect(
        pool.query('SELECT count(*) FROM companies WHERE added_by_user_id IS NOT NULL'),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        pool.query('SELECT id, name, normalized_name, domain, size_band, industry FROM companies'),
      ).resolves.toBeDefined();
    } finally {
      await pool.end();
    }
  });
});
