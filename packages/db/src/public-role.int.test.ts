/**
 * T-964 part 1 (docs/design/T-964.md D2, D3): the role that serves public pages can read three views
 * and nothing else, those views read only system-side tables, and a login of that role is refused
 * every user table.
 */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';
import { TABLE_OWNERS } from './table-owners.js';

const VIEWS = ['public_company_pages', 'public_company_roles', 'public_role_pages'];
const DENIED = '42501';

describe.skipIf(DATABASE_URL === undefined)('T-964 public role catalogue', () => {
  let db: TestDatabase;
  let pool: pg.Pool;

  beforeAll(async () => {
    db = await createTestDatabase();
    pool = db.pool;
  });
  afterAll(async () => {
    await db.drop();
  });

  it('T-964 AC 2: the public role holds SELECT on the three views and no other privilege anywhere', async () => {
    const rows = await pool.query<{ t: string; p: string }>(
      `SELECT c.relname AS t, p.privilege_type AS p
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER')) p(privilege_type)
        WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','f')
          AND has_table_privilege('autopilot_public', c.oid, p.privilege_type)
        ORDER BY 1, 2`,
    );
    expect(rows.rows).toEqual(VIEWS.map((t) => ({ t, p: 'SELECT' })));
    const cols = await pool.query(
      `SELECT 1 FROM information_schema.role_column_grants WHERE grantee = 'autopilot_public'
          AND table_name NOT IN (${VIEWS.map((v) => `'${v}'`).join(',')})`,
    );
    expect(cols.rows).toEqual([]);
  });

  it('T-964 AC 2: every table the three views read is on the system side', async () => {
    const res = await pool.query<{ view: string; t: string }>(
      `WITH RECURSIVE dep(root, oid) AS (
         SELECT c.relname::text, c.oid FROM pg_class c WHERE c.relname = ANY($1) AND c.relkind = 'v'
         UNION
         SELECT dep.root, d.refobjid
           FROM dep JOIN pg_rewrite r ON r.ev_class = dep.oid
           JOIN pg_depend d ON d.objid = r.oid AND d.classid = 'pg_rewrite'::regclass
                           AND d.refclassid = 'pg_class'::regclass AND d.refobjid <> dep.oid)
       SELECT DISTINCT dep.root AS view, c.relname AS t FROM dep JOIN pg_class c ON c.oid = dep.oid
        WHERE c.relkind IN ('r','p') ORDER BY 1, 2`,
      [VIEWS],
    );
    expect(res.rows.length).toBeGreaterThan(0);
    const bad = res.rows.filter((r) => TABLE_OWNERS[r.t]?.side !== 'system');
    expect(bad).toEqual([]);
    expect(new Set(res.rows.map((r) => r.view))).toEqual(new Set(VIEWS));
  });

  it('T-964 AC 1: the three views expose exactly these columns, and none is a description of a crawled job', async () => {
    const res = await pool.query<{ v: string; cols: string }>(
      `SELECT table_name AS v, string_agg(column_name, ',' ORDER BY ordinal_position) AS cols
         FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ANY($1)
        GROUP BY 1 ORDER BY 1`,
      [VIEWS],
    );
    expect(res.rows).toMatchSnapshot();
  });

  it('T-964 AC 2: the login is a member of the public role only, read-only and time-limited', async () => {
    const m = await pool.query<{ r: string }>(
      `SELECT g.rolname AS r FROM pg_auth_members a JOIN pg_roles m ON m.oid = a.member
         JOIN pg_roles g ON g.oid = a.roleid WHERE m.rolname = 'autopilot_public_login'`,
    );
    expect(m.rows.map((r) => r.r).filter((r) => !r.startsWith('rds'))).toEqual([
      'autopilot_public',
    ]);
    const cfg = await pool.query<{ c: string[] }>(
      `SELECT rolconfig AS c FROM pg_roles WHERE rolname = 'autopilot_public_login'`,
    );
    expect(cfg.rows[0]?.c).toEqual(
      expect.arrayContaining([
        'default_transaction_read_only=on',
        'statement_timeout=2s',
        'idle_in_transaction_session_timeout=10s',
      ]),
    );
  });

  it('T-964 AC 2: as the public role, user tables answer permission denied and nothing can be written', async () => {
    const conn = await pool.connect();
    const state = async (text: string) => {
      await conn.query('SAVEPOINT p');
      try {
        await conn.query(text);
        await conn.query('RELEASE SAVEPOINT p');
        return null;
      } catch (err) {
        await conn.query('ROLLBACK TO SAVEPOINT p');
        return (err as { code?: string }).code ?? 'unknown';
      }
    };
    try {
      await conn.query('BEGIN');
      await conn.query('SET LOCAL ROLE autopilot_public');
      for (const t of [
        'users',
        'applications',
        'jobs',
        'posting_reports',
        'public_roles',
        'public_takedowns',
      ])
        expect(await state(`SELECT 1 FROM "${t}" LIMIT 1`), t).toBe(DENIED);
      for (const v of VIEWS) expect(await state(`SELECT 1 FROM ${v} LIMIT 1`), v).toBeNull();
      expect(await state(`DELETE FROM public_roles`)).toBe(DENIED);
      expect(await state(`UPDATE public_role_pages SET title = 'x'`)).not.toBeNull();
      expect(await state(`INSERT INTO public_takedowns (subject_kind) VALUES ('role')`)).toBe(
        DENIED,
      );
    } finally {
      await conn.query('ROLLBACK').catch(() => undefined);
      conn.release();
    }
  });
});
