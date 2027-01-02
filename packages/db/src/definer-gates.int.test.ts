/**
 * Definer gate rule (T-504 review). A gate is a custom GUC that opens a migrator-only policy while
 * one SECURITY DEFINER function runs. Any caller can set a custom GUC, and the gate policies apply
 * inside every definer function, so every definer function must pin every gate to '' with a
 * function-level SET (its own set_config(..., true) still opens its gate inside the call).
 *
 * Add a gate here in the migration that introduces it; the catalog check then fails until every
 * definer function pins it. (This folds in T-512's support-gate catalog check.)
 */
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asRole, createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';

export const DEFINER_GATES = [
  'app.auth_lookup',
  'app.billing_lookup',
  'app.gmail_lookup',
  'app.support_user',
  'app.support_scope',
  'app.support_check',
  'app.audio_sweep',
  'app.job_closure',
  'app.llm_budget',
  'app.enrich_demand',
  'app.notify_lookup',
  'app.files_sweep',
  'app.outbox_admin',
  'app.match_fanout',
  'app.ops_metrics',
  'app.email_fingerprint',
  'app.audit_export',
  'app.account_flags',
  'app.posting_clear',
  'app.push_token_claim',
  // T-965: the employer identity. Every candidate definer pins both, so none of them can see an
  // employer row through the migrator policies of migration 0102.
  'app.employer_user_id',
  'app.employer_org_id',
  // T-965 part 2b: opens employer_users to employer_sign_in only; every other definer pins it.
  'app.employer_sign_in',
  // T-959: opens the pilot run recorder's reads of attempts and email events.
  'app.send_pilot',
  // T-959 part 2: opens the route health window's reads of sends, emails, mailboxes and matches.
  'app.send_health',
  // T-823: opens the board demand answer's read of applications (migration 0126).
  'app.crawl_demand',
  // T-821: opens matches to app_request_posting_detail, to check the caller has seen the job.
  'app.detail_request',
  // T-991: opens one live invite code to app_invite_redeem (migration 0130).
  'app.invite_redeem',
  // T-968 part 4: opens employer jobs, organisations and their domains to the listing worker's
  // functions (migration 0148), which belong to no organisation.
  'app.employer_listing',
  // T-827: opens users' rows that name a job to app_jobs_in_use, which answers with job ids only.
  'app.job_archive',
  // T-1014: opens the reply addresses to the gate's two functions and to the claim of a new one.
  'app.mail_gate',
  'app.drafted_recovery',
  'app.employer_claims',
  // T-956 part 6: opens drafted applications and pending workflow rows to the recovery listing.
  // T-967: opens the employer claim tables and the verified domain claims to the claim definers only.
  // T-969: opens the employer copies, the receipts and what the delivery checks to app_deliver_in_app,
  // app_withdraw_shared, candidate_copy_reads and app_set_org_test.
  'app.in_app_delivery',
  // T-969 AC 7: opens receipts, copies and the notice's outbox rows to app_employer_org_unverified, which
  // runs for no user.
  'app.org_unverified',
  // T-969 part 3d: opens the receipt of an organisation's own copy, and one outbox topic, to
  // employer_set_stage.
  'app.employer_stage',
] as const;

/**
 * T-965: the candidate identity and scope settings. Every employer definer pins these (and every
 * gate above except its own two), so an employer function never acts on a candidate's behalf.
 */
export const CANDIDATE_GUCS = [
  'app.user_id',
  'app.system_scope',
  'app.staff_id',
  'app.state_transition',
  'app.trace_id',
] as const;

/**
 * T-863: the visitor without an account. Not a gate: no policy for autopilot_migrator reads it, so it
 * opens nothing inside a definer function, and autopilot_guest may execute none
 * (guest-role.int.test.ts pins both).
 */
export const GUEST_GUC = 'app.guest_id';

const EMPLOYER_GUCS: readonly string[] = ['app.employer_user_id', 'app.employer_org_id'];
const isEmployerFunction = (fn: string) =>
  /^(employer_|app_current_employer_(org|role)\()/.test(fn);

/**
 * Functions that own a gate set it on purpose and so cannot pin it: the support functions (T-512)
 * leave app.support_user and app.support_scope set for the rest of the transaction.
 */
const SUPPORT_GATES: readonly string[] = [
  'app.support_user',
  'app.support_scope',
  'app.support_check',
];
export function gatesOwnedBy(fn: string): readonly string[] {
  if (fn.startsWith('employer_sign_in(')) return [...EMPLOYER_GUCS, 'app.employer_sign_in'];
  if (isEmployerFunction(fn)) return EMPLOYER_GUCS;
  return /^(support_|app_support_authorize\()/.test(fn) ? SUPPORT_GATES : [];
}

describe.skipIf(DATABASE_URL === undefined)('SECURITY DEFINER gate pins', () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  const alice = randomUUID();
  const bob = randomUUID();

  beforeAll(async () => {
    db = await createTestDatabase();
    pool = db.pool;
    for (const [i, id] of [alice, bob].entries())
      await pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_gate_${String(i)}`,
        `${String(i)}@gate.test`,
      ]);
    await pool.query(
      `INSERT INTO gmail_connections (user_id, email, status, mode, history_cursor)
       VALUES ($1, 'alice@gmail.test', 'active', 'dry_run', '1')`,
      [alice],
    );
  });

  afterAll(async () => {
    await db.drop();
  });

  /**
   * Every `app.*` setting the database reads or sets: in a policy (USING and WITH CHECK) or in a
   * function body in public. Each must be a listed gate or candidate setting, so a gate added in a
   * migration without its line above fails here, not in a review that cannot see the interaction.
   */
  const settingsInUse = async (q: Pick<pg.Pool, 'query'> = pool): Promise<string[]> => {
    const name = String.raw`(app\.[a-z0-9_]+)`;
    const res = await q.query<{ n: string }>(
      `SELECT m[1] AS n
         FROM pg_policies,
              regexp_matches(coalesce(qual, '') || ' ' || coalesce(with_check, ''),
                             $1, 'gi') AS m
       UNION
       SELECT m[1]
         FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace,
              regexp_matches(p.prosrc, $2, 'gi') AS m
        WHERE ns.nspname = 'public'
          AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
       UNION
       SELECT m[1]
         FROM pg_views v, regexp_matches(v.definition, $1, 'gi') AS m
        WHERE v.schemaname = 'public'
       ORDER BY 1`,
      [
        String.raw`current_setting\(\s*'${name}'`,
        String.raw`(?:current_setting|set_config)\(\s*'${name}'`,
      ],
    );
    return res.rows.map((r) => r.n.toLowerCase());
  };
  const KNOWN: readonly string[] = [...DEFINER_GATES, ...CANDIDATE_GUCS, GUEST_GUC];

  it('every app.* setting a policy or a function reads is a listed gate or candidate setting', async () => {
    const used = await settingsInUse();
    expect(used.length).toBeGreaterThanOrEqual(DEFINER_GATES.length);
    expect(used.filter((n) => !KNOWN.includes(n))).toEqual([]);
  });

  it('the drift check sees a gate that a new policy reads and nobody listed', async () => {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('CREATE TABLE gate_drift_probe (id int)');
      await c.query('ALTER TABLE gate_drift_probe ENABLE ROW LEVEL SECURITY');
      await c.query(
        `CREATE POLICY gate_drift_probe_p ON gate_drift_probe FOR SELECT TO autopilot_migrator
           USING (coalesce(current_setting('app.unlisted_gate', true), '') = 'on')`,
      );
      const used = await settingsInUse(c);
      expect(used).toContain('app.unlisted_gate');
      expect(used.filter((n) => !KNOWN.includes(n))).toEqual(['app.unlisted_gate']);
      expect(KNOWN).not.toContain('app.unlisted_gate');
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });

  it('no function body names a setting the drift check cannot read: a built name or a SET statement', async () => {
    // The scan above reads literal names only. A name built at run time (`'app.' || x`, or a
    // variable as the first argument) or a plpgsql `SET [LOCAL] app.x` would open a gate it never sees.
    const res = await pool.query<{ fn: string }>(
      `SELECT p.oid::regprocedure::text AS fn
         FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
        WHERE ns.nspname = 'public'
          AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
          AND (p.prosrc ~* $1 OR p.prosrc ~* $2)
        ORDER BY 1`,
      [
        String.raw`(current_setting|set_config)\(\s*([^'\s]|'app\.'\s*\|\|)`,
        String.raw`(^|[;\s])set\s+(local\s+|session\s+)?"?app\.`,
      ],
    );
    expect(res.rows.map((r) => r.fn)).toEqual([]);
  });

  it('the built-name check sees each form it refuses', async () => {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`CREATE FUNCTION gate_probe_built(x text) RETURNS text LANGUAGE sql
                       AS $$ SELECT current_setting('app.' || x, true) $$`);
      await c.query(`CREATE FUNCTION gate_probe_var(x text) RETURNS text LANGUAGE sql
                       AS $$ SELECT set_config(x, 'on', true) $$`);
      await c.query(`CREATE FUNCTION gate_probe_set() RETURNS void LANGUAGE plpgsql
                       AS $$ BEGIN SET LOCAL app.unlisted_gate = 'on'; END $$`);
      await c.query(`CREATE VIEW gate_probe_view AS
                       SELECT current_setting('app.unlisted_view_gate', true) AS g`);
      const hits = await c.query<{ fn: string }>(
        `SELECT p.proname AS fn FROM pg_proc p
          WHERE p.proname LIKE 'gate_probe_%' AND (p.prosrc ~* $1 OR p.prosrc ~* $2)
          ORDER BY 1`,
        [
          String.raw`(current_setting|set_config)\(\s*([^'\s]|'app\.'\s*\|\|)`,
          String.raw`(^|[;\s])set\s+(local\s+|session\s+)?"?app\.`,
        ],
      );
      expect(hits.rows.map((r) => r.fn)).toEqual([
        'gate_probe_built',
        'gate_probe_set',
        'gate_probe_var',
      ]);
      expect(await settingsInUse(c)).toContain('app.unlisted_view_gate');
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });

  it('every definer function in public pins every gate', async () => {
    const res = await pool.query<{ fn: string; config: string[] | null }>(
      `SELECT p.oid::regprocedure::text AS fn, p.proconfig AS config
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.prosecdef
          AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')`,
    );
    expect(res.rows.length).toBeGreaterThanOrEqual(13);
    const missing = res.rows.flatMap((r) =>
      DEFINER_GATES.filter(
        (g) => !gatesOwnedBy(r.fn).includes(g) && !(r.config ?? []).includes(`${g}=`),
      ).map((g) => `${r.fn}: ${g}`),
    );
    expect(missing).toEqual([]);
  });

  it('T-965: every employer definer pins every candidate setting, and only employer functions read the employer ones', async () => {
    const res = await pool.query<{ fn: string; config: string[] | null }>(
      `SELECT p.oid::regprocedure::text AS fn, p.proconfig AS config
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.prosecdef`,
    );
    const employer = res.rows.filter((r) => isEmployerFunction(r.fn));
    expect(employer.map((r) => r.fn).sort()).toEqual([
      'app_current_employer_org()',
      'app_current_employer_role()',
      'employer_accept_invitation(bytea,text)',
      'employer_accept_terms(integer,text)',
      'employer_affiliation_confirm(uuid,text)',
      'employer_affiliation_end(uuid,text,text)',
      'employer_affiliation_request(uuid,text,text)',
      'employer_claim_check(uuid,text)',
      'employer_claim_create(text,text,bytea,text)',
      'employer_claim_jobs(uuid,uuid[],text)',
      'employer_claim_withdraw(uuid,text)',
      'employer_claimable_jobs(uuid,integer,text)',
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
    ]);
    const missing = employer.flatMap((r) =>
      CANDIDATE_GUCS.filter((g) => !(r.config ?? []).includes(`${g}=`)).map((g) => `${r.fn}: ${g}`),
    );
    expect(missing).toEqual([]);
    for (const r of employer)
      expect(r.config ?? [], r.fn).toContain('search_path=pg_catalog, public');
  });

  it('functions that open a gate are VOLATILE', async () => {
    const res = await pool.query<{ fn: string; vol: string }>(
      `SELECT p.oid::regprocedure::text AS fn, p.provolatile AS vol
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.prosecdef AND p.prosrc LIKE '%set_config(%'`,
    );
    expect(res.rows.filter((r) => r.vol !== 'v').map((r) => r.fn)).toEqual([]);
  });

  it('a gate set by the app role opens nothing in another definer function', async () => {
    await asRole(pool, 'autopilot_app', bob, async (c) => {
      await c.query("SELECT set_config('app.gmail_lookup', 'on', true)");
      await c.query("SELECT set_config('app.auth_lookup', 'on', true)");
      // The app role sees only its own rows; the gate policies are for the migrator only.
      const rows = await c.query('SELECT user_id FROM gmail_connections');
      expect(rows.rowCount).toBe(0);
      const users = await c.query('SELECT id FROM users WHERE id <> $1', [bob]);
      expect(users.rowCount).toBe(0);
      // Each definer function still answers only its own narrow question.
      const owner = await c.query<{ id: string | null }>(
        "SELECT app_gmail_mailbox_owner('alice@gmail.test') AS id",
      );
      expect(owner.rows[0]?.id).toBe(alice);
      const count = await c.query<{ n: number }>('SELECT app_gmail_connection_count() AS n');
      expect(count.rows[0]?.n).toBe(1);
      // The pins are restored on exit: the caller's own setting is unchanged.
      const after = await c.query<{ g: string }>(
        "SELECT current_setting('app.gmail_lookup', true) AS g",
      );
      expect(after.rows[0]?.g).toBe('on');
    });
    await asRole(pool, 'autopilot_worker', null, async (c) => {
      await c.query("SELECT set_config('app.gmail_lookup', 'on', true)");
      const id = await c.query<{ id: string | null }>("SELECT app_auth_user_id('w_gate_0') AS id");
      expect(id.rows[0]?.id).toBe(alice);
      const rows = await c.query('SELECT user_id FROM gmail_connections');
      expect(rows.rowCount).toBe(0);
    });
  });
});
