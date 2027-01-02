/**
 * T-965 AC 1 (and the database half of AC 4): the employer role catalogue.
 *
 * - Every table in `public` is placed on one side in table-owners.ts; a new table that is not fails
 *   here, so it cannot ship without that decision.
 * - The employer role and its login hold no privilege on any candidate, system or shared table,
 *   no column grant, no sequence, and EXECUTE on no definer function but its own allowlist.
 * - What the role does hold is an exact allowlist (the CO-28 style).
 * - The login is a member of autopilot_employer and of nothing else, and no candidate login is a
 *   member of autopilot_employer.
 * - Connected as the deployed login shape, every candidate table answers permission denied.
 * - No foreign key joins the employer tables to the candidate side.
 */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';
import { TABLE_OWNERS, type TableSide } from './table-owners.js';

const ROLES = ['autopilot_employer', 'autopilot_employer_login'] as const;
const VERBS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];
const PERMISSION_DENIED = '42501';

/** Everything the employer role holds on tables: table-level verbs, and columns per verb. */
const TABLE_ALLOWLIST: Record<string, Record<string, readonly string[] | 'table'>> = {
  employer_users: {
    SELECT: ['created_at', 'display_name', 'email', 'id', 'status'],
    UPDATE: ['display_name'],
  },
  employer_orgs: {
    SELECT: ['created_at', 'created_by', 'id', 'kind', 'name', 'updated_at', 'verification_status'],
    UPDATE: ['name'],
  },
  employer_memberships: { SELECT: 'table', DELETE: 'table', UPDATE: ['role'] },
  employer_invitations: {
    SELECT: [
      'accepted_at',
      'accepted_by',
      'created_at',
      'email',
      'expires_at',
      'id',
      'invited_by',
      'org_id',
      'revoked_at',
      'role',
      'updated_at',
    ],
    INSERT: ['email', 'expires_at', 'invited_by', 'org_id', 'role', 'token_hash'],
    UPDATE: ['revoked_at'],
  },
  employer_audit_events: { SELECT: 'table' },
  employer_claimed_jobs: { SELECT: 'table' },
  employer_link_requests: { SELECT: 'table' },
  employer_permissions: { SELECT: 'table' },
  // T-968: jobs, their form drafts and versions. Status, the live form and the listed job id are
  // written only by employer_publish_job (and, in part 4, the listing definers).
  employer_jobs: {
    SELECT: 'table',
    INSERT: [
      'closing_at',
      'created_by',
      'description',
      'org_id',
      'pay_currency',
      'pay_max',
      'pay_min',
      'pay_period',
      'place_ids',
      'remote_countries',
      'remote_policy',
      'title',
    ],
    UPDATE: [
      'closing_at',
      'description',
      'pay_currency',
      'pay_max',
      'pay_min',
      'pay_period',
      'place_ids',
      'remote_countries',
      'remote_policy',
      'title',
    ],
  },
  employer_form_drafts: {
    SELECT: 'table',
    INSERT: ['draft', 'job_id', 'org_id', 'updated_by'],
    UPDATE: ['draft', 'updated_by'],
  },
  employer_form_versions: { SELECT: 'table' },
  // T-837: events and their parts are read here; every write comes with T-836, through definers.
  events: { SELECT: 'table' },
  event_orgs: { SELECT: 'table' },
  event_booths: { SELECT: 'table' },
  event_booth_jobs: { SELECT: 'table' },
  event_sessions: { SELECT: 'table' },
  // T-836: either organisation of an affiliation reads it; the definers write it.
  org_affiliations: { SELECT: 'table' },
  // T-969: written only by employer_set_stage.
  employer_application_stages: { SELECT: 'table' },
  // T-966: the non-secret columns of its own organisation's claims; never token_hash.
  employer_domain_claims: {
    SELECT: [
      'created_at',
      'domain',
      'evidence',
      'expires_at',
      'fail_count',
      'flags',
      'id',
      'last_checked_at',
      'method',
      'org_id',
      'side',
      'status',
      'updated_at',
      'verified_at',
    ],
  },
};

/** Employer-side tables the employer role holds no grant on at all (staff-only, T-966 D4). */
const NO_EMPLOYER_GRANT = ['employer_verification_disputes'];

const FUNCTION_ALLOWLIST = [
  'app_current_employer_org()',
  'app_current_employer_role()',
  'app_current_employer_user()',
  'employer_accept_invitation(bytea,text)',
  'employer_accept_terms(integer,text)',
  'employer_affiliation_confirm(uuid,text)',
  'employer_affiliation_end(uuid,text,text)',
  'employer_affiliation_request(uuid,text,text)',
  'employer_claimable_jobs(uuid,integer,text)',
  'employer_claim_check(uuid,text)',
  'employer_claim_create(text,text,bytea,text)',
  'employer_claim_jobs(uuid,uuid[],text)',
  'employer_claim_withdraw(uuid,text)',
  'employer_close_job(uuid,text)',
  'employer_create_org(text,text)',
  'employer_create_org(text,text,text)',
  'employer_event_transition(uuid,text,text,text)',
  'employer_find_places(text)',
  'employer_grant_permission(uuid,text,text,boolean,text)',
  'employer_list_applications(uuid,date,uuid,integer,text)',
  'employer_membership_role(uuid)',
  'employer_orgs_of()',
  'employer_places(uuid[])',
  'employer_publish_job(uuid,jsonb,text,text,boolean,text)',
  'employer_read_application(uuid,text)',
  'employer_read_shared(text,uuid,text)',
  'employer_record_audit(text,text,text,text)',
  'employer_reopen_job(uuid,timestamp with time zone,text)',
  'employer_search_cards(bytea,jsonb,integer,text)',
  'employer_self_id_counts(uuid,text)',
  'employer_set_delivery_choice(text,text)',
  'employer_set_stage(uuid,text,text)',
  'employer_sign_in(text,text,text,text)',
  'employer_withdraw_permission(uuid,text)',
];

describe.skipIf(DATABASE_URL === undefined)('T-965 employer role catalogue', () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let tables: string[];

  const sideOf = (t: string): TableSide | undefined => TABLE_OWNERS[t]?.side;
  const closed = () => tables.filter((t) => sideOf(t) !== 'employer');

  beforeAll(async () => {
    db = await createTestDatabase();
    pool = db.pool;
    const res = await pool.query<{ t: string }>(
      `SELECT c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f') ORDER BY 1`,
    );
    tables = res.rows.map((r) => r.t);
  });

  afterAll(async () => {
    await db.drop();
  });

  it('T-965 AC 1: every table in public is placed on one side, and the map names no other table', () => {
    expect(tables.filter((t) => sideOf(t) === undefined)).toEqual([]);
    expect(Object.keys(TABLE_OWNERS).filter((t) => !tables.includes(t))).toEqual([]);
    expect(tables.filter((t) => sideOf(t) === 'employer').sort()).toEqual(
      [...Object.keys(TABLE_ALLOWLIST), ...NO_EMPLOYER_GRANT].sort(),
    );
    for (const [t, owner] of Object.entries(TABLE_OWNERS)) expect(owner.why, t).not.toBe('');
  });

  it('T-965 AC 1: the employer role holds no privilege on any candidate, system or shared table', async () => {
    const held: string[] = [];
    for (const role of ROLES)
      for (const t of closed()) {
        const res = await pool.query<{ any: boolean; cols: boolean }>(
          `SELECT ${VERBS.map((v) => `has_table_privilege($1, $2, '${v}')`).join(' OR ')} AS any,
                  has_any_column_privilege($1, $2, 'SELECT, INSERT, UPDATE, REFERENCES') AS cols`,
          [role, `public.${t}`],
        );
        if (res.rows[0]?.any === true || res.rows[0]?.cols === true) held.push(`${role} ${t}`);
      }
    expect(held).toEqual([]);
  });

  it('T-965 AC 1: what the employer role holds on tables is exactly the allowlist', async () => {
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

  it('T-965 AC 1: no sequence, no schema but public (usage only), and only its own definer functions', async () => {
    const seqs = await pool.query<{ s: string }>(
      `SELECT c.relname AS s FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind = 'S' AND (has_sequence_privilege('autopilot_employer', c.oid, 'USAGE')
           OR has_sequence_privilege('autopilot_employer', c.oid, 'SELECT')
           OR has_sequence_privilege('autopilot_employer', c.oid, 'UPDATE'))`,
    );
    expect(seqs.rows).toEqual([]);
    const schemas = await pool.query<{ s: string; create: boolean }>(
      `SELECT nspname AS s, has_schema_privilege('autopilot_employer', oid, 'CREATE') AS create
         FROM pg_namespace WHERE nspname NOT LIKE 'pg\\_%' AND nspname <> 'information_schema'
          AND has_schema_privilege('autopilot_employer', oid, 'USAGE') ORDER BY 1`,
    );
    expect(schemas.rows).toEqual([{ s: 'public', create: false }]);
    // PUBLIC holds EXECUTE on a function unless it is revoked, so this also catches a candidate
    // definer whose migration forgot REVOKE ALL ... FROM PUBLIC.
    const fns = await pool.query<{ fn: string }>(
      `SELECT p.oid::regprocedure::text AS fn FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND has_function_privilege('autopilot_employer', p.oid, 'EXECUTE')
          AND (p.prosecdef OR p.proname LIKE '%employer%') ORDER BY 1`,
    );
    expect(fns.rows.map((r) => r.fn)).toEqual(FUNCTION_ALLOWLIST);
  });

  it('T-965 AC 1: the login is a member of autopilot_employer only, and no candidate login is a member of it', async () => {
    const members = await pool.query<{ member: string; grp: string }>(
      `SELECT m.rolname AS member, g.rolname AS grp FROM pg_auth_members a
         JOIN pg_roles m ON m.oid = a.member JOIN pg_roles g ON g.oid = a.roleid
        WHERE (m.rolname IN ('autopilot_employer', 'autopilot_employer_login')
           OR g.rolname IN ('autopilot_employer', 'autopilot_employer_login'))
          AND m.rolname NOT LIKE 't\\_%' ORDER BY 1, 2`,
    );
    expect(members.rows).toEqual([
      { member: 'autopilot_employer_login', grp: 'autopilot_employer' },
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
      { r: 'autopilot_employer', login: false, superuser: false, bypass: false },
      { r: 'autopilot_employer_login', login: true, superuser: false, bypass: false },
    ]);
  });

  it('T-965 AC 1: connected as the employer login, every candidate, system and shared table answers permission denied', async () => {
    const conn = new pg.Client({ connectionString: await db.loginUrl('employer') });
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
      await conn.query("SELECT set_config('role', 'autopilot_employer', true)");
      const open: string[] = [];
      // A view that cannot be written answers "cannot delete from view" before any grant is asked (T-865's card view).
      const views = new Set(
        (
          await db.pool.query<{ t: string }>(
            "SELECT c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'v'",
          )
        ).rows.map((r) => r.t),
      );
      for (const t of closed()) {
        if ((await state(`SELECT 1 FROM "${t}" LIMIT 1`)) !== PERMISSION_DENIED) open.push(t);
        if (!views.has(t) && (await state(`DELETE FROM "${t}"`)) !== PERMISSION_DENIED)
          open.push(`${t} (delete)`);
      }
      expect(open).toEqual([]);
      for (const other of [
        'autopilot_app',
        'autopilot_worker',
        'autopilot_api_system',
        'autopilot_gmail',
      ])
        expect(await state(`SET LOCAL ROLE ${other}`), other).toBe(PERMISSION_DENIED);
    } finally {
      await conn.query('ROLLBACK').catch(() => undefined);
      await conn.end();
    }
  });

  it('T-965 AC 4: no foreign key joins an employer or shared table to the candidate or system side', async () => {
    const res = await pool.query<{ from: string; to: string }>(
      `SELECT cf.relname AS from, ct.relname AS to FROM pg_constraint k
         JOIN pg_class cf ON cf.oid = k.conrelid JOIN pg_class ct ON ct.oid = k.confrelid
         JOIN pg_namespace n ON n.oid = cf.relnamespace
        WHERE k.contype = 'f' AND n.nspname = 'public'`,
    );
    const employerSide = (t: string) => sideOf(t) === 'employer' || sideOf(t) === 'shared';
    expect(res.rows.filter((r) => employerSide(r.from) !== employerSide(r.to))).toEqual([]);
    // No employer table has a column that names the candidate side.
    const cols = await pool.query<{ t: string; c: string }>(
      `SELECT table_name AS t, column_name AS c FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name IN ('user_id', 'workos_user_id', 'application_id', 'profile_id')`,
    );
    expect(cols.rows.filter((r) => employerSide(r.t))).toEqual([]);
  });
});
