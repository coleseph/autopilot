/**
 * T-966 part 1, test 7 and build condition 2 on #744: the verifier role catalogue.
 *
 * - autopilot_verifier holds exactly an allowlist: read and update claims, read organisations and
 *   update their verification_status, insert audit rows, and read column lists of companies and
 *   company_boards. Nothing else on any table, no sequence, no schema but public, and EXECUTE on
 *   no definer function. (The one outbox event kind of the design needs a definer; it is added
 *   with the lapse path in part 2 and then appears in FUNCTION_ALLOWLIST below.)
 * - It holds no privilege on a candidate, system or shared table beyond the two reference tables.
 * - The login is a member of autopilot_verifier only, and nothing else is a member of it.
 * - autopilot_employer still cannot read companies, token hashes or disputes.
 */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';
import { TABLE_OWNERS } from './table-owners.js';

const ROLES = ['autopilot_verifier', 'autopilot_verifier_login'] as const;
const VERBS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];

const TABLE_ALLOWLIST: Record<string, Record<string, readonly string[] | 'table'>> = {
  employer_domain_claims: {
    SELECT: 'table',
    UPDATE: ['evidence', 'fail_count', 'flags', 'last_checked_at', 'status', 'verified_at'],
  },
  employer_orgs: {
    SELECT: ['id', 'kind', 'name', 'verification_status'],
    UPDATE: ['verification_status'],
  },
  employer_audit_events: { INSERT: ['action', 'org_id', 'subject_id', 'subject_kind', 'trace_id'] },
  companies: { SELECT: ['domain', 'id', 'name', 'normalized_name'] },
  company_boards: {
    SELECT: ['ats', 'company_id', 'confirmed_via', 'health', 'id', 'retired_at', 'slug', 'url'],
  },
};

/** No definer function yet: the outbox definer arrives with part 2. */
const FUNCTION_ALLOWLIST: string[] = [];

describe.skipIf(DATABASE_URL === undefined)('T-966 verifier role catalogue', () => {
  let db: TestDatabase;
  let pool: pg.Pool;

  beforeAll(async () => {
    db = await createTestDatabase();
    pool = db.pool;
  });
  afterAll(async () => {
    await db.drop();
  });

  it('T-966 test 7: what the verifier role holds on tables is exactly the allowlist', async () => {
    const res = await pool.query<{ t: string; verb: string; col: string | null }>(
      `SELECT table_name AS t, privilege_type AS verb, NULL::text AS col
         FROM information_schema.role_table_grants
        WHERE grantee = ANY($1) AND table_schema = 'public'
       UNION ALL
       SELECT p.table_name, p.privilege_type, p.column_name
         FROM information_schema.column_privileges p
        WHERE p.grantee = ANY($1) AND p.table_schema = 'public'
          AND NOT EXISTS (SELECT 1 FROM information_schema.role_table_grants g
                           WHERE g.grantee = p.grantee AND g.table_schema = 'public'
                             AND g.table_name = p.table_name AND g.privilege_type = p.privilege_type)`,
      [[...ROLES]],
    );
    const got: Record<string, Record<string, string[] | 'table'>> = {};
    for (const r of res.rows) {
      const byVerb = (got[r.t] ??= {});
      if (r.col === null) byVerb[r.verb] = 'table';
      else if (byVerb[r.verb] !== 'table') ((byVerb[r.verb] ??= []) as string[]).push(r.col);
    }
    for (const byVerb of Object.values(got))
      for (const v of Object.keys(byVerb)) {
        const cols = byVerb[v];
        if (Array.isArray(cols)) cols.sort();
      }
    expect(got).toEqual(TABLE_ALLOWLIST);
  });

  it('T-966 test 7: the verifier holds nothing on a candidate, system or shared table beyond its two reference tables', async () => {
    const tables = (
      await pool.query<{ t: string }>(
        `SELECT c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')`,
      )
    ).rows.map((r) => r.t);
    const held: string[] = [];
    for (const t of tables) {
      if (t in TABLE_ALLOWLIST) continue;
      for (const role of ROLES) {
        const res = await pool.query<{ any: boolean; cols: boolean }>(
          `SELECT ${VERBS.map((v) => `has_table_privilege($1, $2, '${v}')`).join(' OR ')} AS any,
                  has_any_column_privilege($1, $2, 'SELECT, INSERT, UPDATE, REFERENCES') AS cols`,
          [role, `public.${t}`],
        );
        if (res.rows[0]?.any === true || res.rows[0]?.cols === true) held.push(`${role} ${t}`);
      }
    }
    expect(held).toEqual([]);
    // The two it does read are candidate-side reference data, and nothing here is user-owned.
    expect(TABLE_OWNERS['companies']?.side).toBe('candidate');
    expect(TABLE_OWNERS['company_boards']?.side).toBe('candidate');
  });

  it('T-966 test 7: it cannot read the column that names a candidate account, and holds no sequence, schema or definer', async () => {
    const col = await pool.query<{ ok: boolean }>(
      `SELECT has_column_privilege('autopilot_verifier', 'public.companies', 'added_by_user_id', 'SELECT') AS ok`,
    );
    expect(col.rows[0]?.ok).toBe(false);
    const seqs = await pool.query<{ s: string }>(
      `SELECT c.relname AS s FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind = 'S' AND (has_sequence_privilege('autopilot_verifier', c.oid, 'USAGE')
           OR has_sequence_privilege('autopilot_verifier', c.oid, 'SELECT')
           OR has_sequence_privilege('autopilot_verifier', c.oid, 'UPDATE'))`,
    );
    expect(seqs.rows).toEqual([]);
    const schemas = await pool.query<{ s: string; create: boolean }>(
      `SELECT nspname AS s, has_schema_privilege('autopilot_verifier', oid, 'CREATE') AS create
         FROM pg_namespace WHERE nspname NOT LIKE 'pg\\_%' AND nspname <> 'information_schema'
          AND has_schema_privilege('autopilot_verifier', oid, 'USAGE') ORDER BY 1`,
    );
    expect(schemas.rows).toEqual([{ s: 'public', create: false }]);
    const fns = await pool.query<{ fn: string }>(
      `SELECT p.oid::regprocedure::text AS fn FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.prosecdef
          AND has_function_privilege('autopilot_verifier', p.oid, 'EXECUTE') ORDER BY 1`,
    );
    expect(fns.rows.map((r) => r.fn)).toEqual(FUNCTION_ALLOWLIST);
  });

  it('T-966 test 7: the login is a member of autopilot_verifier only, and nothing else is a member of it', async () => {
    const members = await pool.query<{ member: string; grp: string }>(
      `SELECT m.rolname AS member, g.rolname AS grp FROM pg_auth_members a
         JOIN pg_roles m ON m.oid = a.member JOIN pg_roles g ON g.oid = a.roleid
        WHERE (m.rolname = ANY($1) OR g.rolname = ANY($1))
          AND m.rolname NOT LIKE 't\\_%' AND g.rolname <> 'rds_iam' ORDER BY 1, 2`,
      [[...ROLES]],
    );
    expect(members.rows).toEqual([
      { member: 'autopilot_verifier_login', grp: 'autopilot_verifier' },
    ]);
    const flags = await pool.query<{
      r: string;
      login: boolean;
      superuser: boolean;
      bypass: boolean;
    }>(
      `SELECT rolname AS r, rolcanlogin AS login, rolsuper AS superuser, rolbypassrls AS bypass
         FROM pg_roles WHERE rolname = ANY($1) ORDER BY 1`,
      [[...ROLES]],
    );
    expect(flags.rows).toEqual([
      { r: 'autopilot_verifier', login: false, superuser: false, bypass: false },
      { r: 'autopilot_verifier_login', login: true, superuser: false, bypass: false },
    ]);
  });

  it('T-966 test 7: connected as the verifier login, candidate tables answer permission denied and no other role can be taken', async () => {
    const conn = new pg.Client({ connectionString: await db.loginUrl('verifier') });
    await conn.connect();
    const state = async (text: string): Promise<string | null> => {
      await conn.query('SAVEPOINT probe');
      try {
        await conn.query(text);
        await conn.query('RELEASE SAVEPOINT probe');
        return null;
      } catch (err) {
        await conn.query('ROLLBACK TO SAVEPOINT probe');
        return (err as { code?: string }).code ?? 'unknown';
      }
    };
    try {
      await conn.query('BEGIN');
      for (const t of [
        'users',
        'applications',
        'answers',
        'outbox',
        'files',
        'employer_users',
        'employer_memberships',
        'employer_invitations',
        'employer_verification_disputes',
      ])
        expect(await state(`SELECT 1 FROM "${t}" LIMIT 1`), t).toBe('42501');
      for (const other of [
        'autopilot_app',
        'autopilot_worker',
        'autopilot_employer',
        'autopilot_gmail',
        'autopilot_migrator',
      ])
        expect(await state(`SET LOCAL ROLE ${other}`), other).toBe('42501');
    } finally {
      await conn.query('ROLLBACK').catch(() => undefined);
      await conn.end();
    }
  });

  it('T-966 test 7: autopilot_employer still cannot read companies or the claim token hash, and holds nothing on disputes', async () => {
    for (const role of ['autopilot_employer', 'autopilot_employer_login']) {
      const q = async (sql: string, ...args: string[]) =>
        (await pool.query<{ ok: boolean }>(sql, [role, ...args])).rows[0]?.ok;
      expect(
        await q("SELECT has_any_column_privilege($1, 'public.companies', 'SELECT') AS ok"),
      ).toBe(false);
      expect(
        await q("SELECT has_any_column_privilege($1, 'public.company_boards', 'SELECT') AS ok"),
      ).toBe(false);
      expect(
        await q(
          "SELECT has_column_privilege($1, 'public.employer_domain_claims', 'token_hash', 'SELECT') AS ok",
        ),
      ).toBe(false);
      expect(
        await q(
          "SELECT has_any_column_privilege($1, 'public.employer_verification_disputes', 'SELECT, INSERT, UPDATE, REFERENCES') AS ok",
        ),
      ).toBe(false);
      expect(
        await q(
          "SELECT has_table_privilege($1, 'public.employer_verification_disputes', 'DELETE') AS ok",
        ),
      ).toBe(false);
    }
  });
});
