/**
 * CO-28 (expand): the `autopilot_gmail` group role holds exactly what the Gmail fleet uses and
 * nothing else. The positive half runs the generic worker loop (scheduler, worker slots, the
 * per-user budget) as that role, on top of the Gmail worker suite in packages/inbox. The negative
 * half is an exact allowlist over every privilege, policy and membership the role has, so a grant
 * added later fails here until it is listed with its reason.
 */
import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from './client.js';
import { claimDueJobs, ensureJobRuns, finishJobRun, readJobRuns } from './job-runs.js';
import { loadEntitlements } from './billing.js';
import { readAiConsent, writeAiConsent } from './ai-consent.js';
import { claimOutbox } from './outbox.js';
import { llmActiveUsers, releaseBudget, reserveUserBudget, settleBudget } from './llm-budget.js';
import { withSystemTx, withUserTx } from './tx.js';
import { acquireWorkerSlot, releaseWorkerSlot, renewWorkerSlot } from './worker-slots.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  loginDatabase,
  sqlState,
  type TestDatabase,
} from './__tests__/db.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
/** table -> verbs, each with the reason the Gmail fleet needs it. */
const TABLES: Record<string, string> = {
  // The Gmail worker's own data (packages/inbox gmail/worker.ts through packages/db gmail.ts).
  gmail_connections: 'DELETE,SELECT,UPDATE',
  email_events: 'DELETE,INSERT,SELECT',
  undo_log: 'DELETE,INSERT,SELECT,UPDATE',
  interview_items: 'DELETE,INSERT,SELECT',
  // T-847: what an interview invitation's calendar part said (replaced when the event moves).
  interview_invitations: 'DELETE,INSERT,SELECT,UPDATE',
  // T-728 email outcomes: match an employer email to the user's application and move it through
  // the state machine (applyTransition writes its event row).
  applications: 'SELECT',
  application_events: 'INSERT,SELECT',
  // The generic worker loop run in this role: the outbox dispatcher claims and settles (and a state move enqueues its effects),
  // the scheduler leases job rows, every system scope writes its audit row, and the gateway
  // writes and sums the per-user ledger.
  outbox: 'INSERT,SELECT,UPDATE',
  job_runs: 'INSERT,SELECT,UPDATE',
  audit_events: 'INSERT',
  llm_calls: 'INSERT,SELECT',
  // T-980: the plan's model limits, own row only, which the gateway asks for before every call.
  entitlements: 'SELECT',
};

/** Column-only grants, by table: what the email-outcome linker reads and writes, nothing wider. */
const COLUMN_GRANTS = [
  'applications UPDATE',
  'companies SELECT',
  'email_events UPDATE',
  // T-847: a moved or cancelled invitation changes the item's time, status and cancelled mark.
  'interview_items UPDATE',
  'jobs SELECT',
  // T-847: the person's time zone, own row only, so a reply-by day ends where they are.
  'user_settings SELECT',
  // T-924: the consent answer the gateway reads before any model call, own user row only.
  'users SELECT',
];

/** Definer functions the role may execute: the scheduler's due list, worker slots, the per-user budget. */
const FUNCTIONS = [
  'app_gmail_due_syncs(integer,integer)',
  'app_worker_slot_acquire(text,text,integer,integer)',
  'app_worker_slot_release(text,integer,uuid)',
  'app_worker_slot_renew(text,integer,uuid,integer)',
  'app_worker_slot_sweep_claim(text,text,integer)',
  'app_worker_slot_sweep_finish(text,integer,uuid)',
  'llm_active_users()',
  'llm_budget_release(uuid)',
  'llm_budget_reserve(text,bigint,bigint,bigint)',
  // T-980: the hold with its share and pot, which is the one that the gateway asks for.
  'llm_budget_reserve_v2(text,bigint,bigint,bigint,text,bigint)',
  'llm_budget_settle(uuid,bigint)',
];

/** Policies naming the role: `<table>.<policy>` with the command each covers. */
const POLICIES = [
  'application_events.application_events_user_isolation_gmail ALL',
  'applications.applications_user_isolation_gmail ALL',
  'audit_events.audit_events_system_insert_gmail INSERT',
  'audit_events.audit_events_user_insert_gmail INSERT',
  'email_events.email_events_user_isolation_gmail ALL',
  'entitlements.entitlements_read_mail SELECT',
  'gmail_connections.gmail_connections_user_isolation_gmail ALL',
  'interview_invitations.interview_invitations_user_isolation_gmail ALL',
  'interview_items.interview_items_user_isolation_gmail ALL',
  'job_runs.job_runs_scheduler_gmail ALL',
  'llm_calls.llm_calls_user_isolation_gmail ALL',
  'outbox.outbox_drain_gmail ALL',
  'outbox.outbox_user_insert_gmail INSERT',
  'outbox.outbox_user_select_gmail SELECT',
  'undo_log.undo_log_user_isolation_gmail ALL',
  'user_settings.user_settings_timezone_gmail SELECT',
  'users.users_ai_consent_gmail SELECT',
];

describe.skipIf(DATABASE_URL === undefined)('autopilot_gmail group role (CO-28)', () => {
  let tdb: TestDatabase;
  let db: Database;
  const alice = randomUUID();
  const q = (text: string, values: unknown[] = []) =>
    tdb.pool.query<Record<string, unknown>>(text, values);
  const sys = <T>(
    scope: 'job_scheduler' | 'worker_slots',
    fn: Parameters<typeof withSystemTx<T>>[2],
  ) => withSystemTx(db, { scope, reason: 'test', trace: testTraceOrigin() }, fn, 'autopilot_gmail');

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = createDatabase(tdb.pool);
    await q("INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'w_gg', 'gg@x.test')", [
      alice,
    ]);
  });
  afterAll(async () => {
    await tdb.drop();
  });

  describe('the generic worker loop runs as the role', () => {
    it('the scheduler seeds, leases, extends and finishes a job', async () => {
      const names = ['inbox.gmail_poll'];
      expect(await sys('job_scheduler', (tx) => ensureJobRuns(tx, names, () => 0))).toBe(1);
      const [lease] = await sys('job_scheduler', (tx) =>
        claimDueJobs(tx, names, 'gmail-task', () => 60),
      );
      expect(lease?.name).toBe('inbox.gmail_poll');
      if (lease === undefined) return;
      await sys('job_scheduler', (tx) => finishJobRun(tx, lease, 300, null));
      const [state] = await sys('job_scheduler', (tx) => readJobRuns(tx, names));
      expect(state?.lastOkAt).not.toBeNull();
      expect(state?.lockedBy).toBeNull();
    });

    it('outbox_drain sees and claims only the Gmail topics; another topic is invisible and cannot be updated', async () => {
      const draft = await q(
        `INSERT INTO outbox (user_id, topic, payload, idempotency_key, status) VALUES ($1, 'workflow.draft', '{"secret":"x"}', $2, 'pending') RETURNING id`,
        [alice, `draft-${randomUUID()}`],
      );
      const sync = await q(
        `INSERT INTO outbox (user_id, topic, payload, idempotency_key, status) VALUES ($1, 'gmail.sync', jsonb_build_object('userId', $3::text, 'historyId', '1'), $2, 'pending') RETURNING id`,
        [alice, `sync-${randomUUID()}`, alice],
      );
      const draftId = String(draft.rows[0]?.['id']);
      const syncId = String(sync.rows[0]?.['id']);
      const seen = await withSystemTx(
        db,
        { scope: 'outbox_drain', reason: 'test', trace: testTraceOrigin() },
        async (tx) => {
          const all = await tx.execute(sql`SELECT id, topic FROM outbox`);
          const upd = await tx.execute(
            sql`UPDATE outbox SET attempts = attempts + 1 WHERE id = ${draftId}::uuid RETURNING id`,
          );
          const claimed = await claimOutbox(tx, 50);
          return { topics: all.rows.map((r) => String(r['topic'])), upd: upd.rows.length, claimed };
        },
        'autopilot_gmail',
      );
      expect(seen.topics).toContain('gmail.sync');
      expect(seen.topics).not.toContain('workflow.draft');
      expect(seen.upd).toBe(0);
      expect(seen.claimed.map((m) => m.id)).toEqual([syncId]);
      const after = await q('SELECT attempts, status FROM outbox WHERE id = $1', [draftId]);
      expect(after.rows[0]).toMatchObject({ attempts: 0, status: 'pending' });
      // And it cannot write another topic's row under the scope either.
      await expect(
        withSystemTx(
          db,
          { scope: 'outbox_drain', reason: 'test', trace: testTraceOrigin() },
          (tx) =>
            tx.execute(
              sql`INSERT INTO outbox (user_id, topic, payload, idempotency_key, status) VALUES (${alice}::uuid, 'workflow.draft', '{}', ${`x-${randomUUID()}`}, 'pending')`,
            ),
          'autopilot_gmail',
        ),
      ).rejects.toThrow();
    });

    it('job_runs under job_scheduler shows only the Gmail poll', async () => {
      await q(
        "INSERT INTO job_runs (name, due_at) VALUES ('discovery.other_job', now()) ON CONFLICT DO NOTHING",
      );
      const names = await sys('job_scheduler', async (tx) =>
        (await tx.execute(sql`SELECT name FROM job_runs`)).rows.map((r) => String(r['name'])),
      );
      expect(names).not.toContain('discovery.other_job');
    });

    it('the deployed-shaped gmail login can become the role, and only it (not autopilot_app)', async () => {
      const data = await loginDataAccess(tdb, 'gmail', { max: 1 });
      try {
        await data.withSystemTx(
          { scope: 'worker_slots', reason: 'test', trace: testTraceOrigin() },
          () => Promise.resolve(),
        );
        await data.withUserTx(alice, () => Promise.resolve());
        await expect(
          withUserTx(
            await loginDatabase(tdb, 'gmail', { max: 1 }),
            alice,
            () => Promise.resolve(),
            'autopilot_app',
          ),
        ).rejects.toThrow();
      } finally {
        await data.close();
      }
    });

    it("reads the user's own AI consent answer and nothing else on users (T-924)", async () => {
      const bob = randomUUID();
      await q("INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'w_gg2', 'gg2@x.test')", [
        bob,
      ]);
      // The role may read the answer, never write it (the API and the worker login do that).
      await expect(
        withUserTx(db, alice, (tx) => writeAiConsent(tx, alice, 'granted', 1), 'autopilot_gmail'),
      ).rejects.toThrow();
      await q(
        "UPDATE users SET ai_consent = 'granted', ai_consent_version = 1, ai_consent_at = now() WHERE id = $1",
        [alice],
      );
      const read = await withUserTx(db, alice, (tx) => readAiConsent(tx, alice), 'autopilot_gmail');
      expect(read.answer).toBe('granted');
      // Another user's row is invisible, and no other column of users is readable.
      const other = await withUserTx(db, alice, (tx) => readAiConsent(tx, bob), 'autopilot_gmail');
      expect(other.answer).toBeNull();
      await expect(
        withUserTx(
          db,
          alice,
          (tx) => tx.execute(sql`SELECT email FROM users WHERE id = ${alice}`),
          'autopilot_gmail',
        ),
      ).rejects.toThrow();
    });

    it("reads the plan's limits, or the gateway refuses every model call (T-980)", async () => {
      const plan = await withUserTx(
        db,
        alice,
        (tx) => loadEntitlements(tx, alice),
        'autopilot_gmail',
      );
      expect(plan.planKey).toBe('free');
    });

    it('holds budget with a share and a pot and counts active people, as the gateway does (T-980)', async () => {
      const [held, people] = await withUserTx(
        db,
        alice,
        async (tx) => [
          await reserveUserBudget(tx, {
            route: 'r',
            worstMicros: 10,
            userLimitMicros: 1e6,
            routeLimitMicros: 1e6,
            shareOptions: { share: 'people', potLimitMicros: 1e6 },
          }),
          await llmActiveUsers(tx),
        ],
        'autopilot_gmail',
      );
      expect(held).toMatchObject({ ok: true });
      expect(people).toBeTypeOf('number');
    });

    it('a worker slot is leased, renewed and released', async () => {
      const lease = await sys('worker_slots', (tx) =>
        acquireWorkerSlot(tx, { role: 'gmail', holder: 'task-1', maxSlots: 2, leaseSeconds: 60 }),
      );
      expect(lease?.slot).toBe(0);
      if (lease === undefined) return;
      expect(await sys('worker_slots', (tx) => renewWorkerSlot(tx, lease, 60))).toBe(true);
      expect(await sys('worker_slots', (tx) => releaseWorkerSlot(tx, lease))).toBe(true);
    });

    it('the per-user budget holds, settles and releases for the transaction user', async () => {
      const req = {
        route: 'classifyEmail',
        worstMicros: 1000,
        userLimitMicros: 1e6,
        routeLimitMicros: 1e7,
      };
      const held = await withUserTx(
        db,
        alice,
        (tx) => reserveUserBudget(tx, req),
        'autopilot_gmail',
      );
      expect(held).toMatchObject({ ok: true });
      if (!held.ok) return;
      await withUserTx(
        db,
        alice,
        (tx) =>
          settleBudget(tx, { reservationId: held.reservationId, actualMicros: 400, shared: false }),
        'autopilot_gmail',
      );
      const again = await withUserTx(
        db,
        alice,
        (tx) => reserveUserBudget(tx, req),
        'autopilot_gmail',
      );
      if (!again.ok) throw new Error('expected a second hold');
      await withUserTx(
        db,
        alice,
        (tx) => releaseBudget(tx, { reservationId: again.reservationId, shared: false }),
        'autopilot_gmail',
      );
    });

    it('only a listed role can be named for a transaction', async () => {
      const req = { scope: 'worker_slots' as const, reason: 'test', trace: testTraceOrigin() };
      await expect(
        withSystemTx(db, req, () => Promise.resolve(), 'autopilot_ops' as never),
      ).rejects.toThrow(/not a system transaction role/);
      await expect(
        withUserTx(db, alice, () => Promise.resolve(), 'autopilot_ops' as never),
      ).rejects.toThrow(/not a user transaction role/);
    });

    it('every system transaction wrote its audit row as the role', async () => {
      const n = await q(
        "SELECT count(*)::int AS n FROM audit_events WHERE action = 'system_scope.use' AND target_id IN ('job_scheduler','worker_slots')",
      );
      expect(Number(n.rows[0]?.['n'])).toBeGreaterThan(0);
    });
  });

  describe('nothing beyond the allowlist (exact equality)', () => {
    it('table privileges, verb by verb', async () => {
      const { rows } = await q(
        `SELECT c.relname AS t,
                string_agg(v.verb, ',' ORDER BY v.verb) FILTER (
                  WHERE has_table_privilege('autopilot_gmail', c.oid, v.verb)) AS p
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
           CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER')) v(verb)
          WHERE c.relkind IN ('r','p','v','m','f')
          GROUP BY c.relname HAVING bool_or(has_table_privilege('autopilot_gmail', c.oid, v.verb))`,
      );
      expect(Object.fromEntries(rows.map((r) => [r['t'], r['p']]))).toEqual(TABLES);
    });

    it('column-only grants are exactly the email-outcome linker list, no sequence or schema privilege beyond usage on public', async () => {
      const cols = await q(
        `SELECT c.relname || ' ' || v.verb AS g FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
          CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE')) v(verb)
          WHERE c.relkind IN ('r','p')
            AND has_any_column_privilege('autopilot_gmail', c.oid, v.verb)
            AND NOT has_table_privilege('autopilot_gmail', c.oid, v.verb)
          ORDER BY 1`,
      );
      expect(cols.rows.map((r) => r['g'])).toEqual(COLUMN_GRANTS);
      const seq = await q(
        `SELECT c.relname AS s FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
          WHERE c.relkind = 'S' AND (has_sequence_privilege('autopilot_gmail', c.oid, 'USAGE') OR has_sequence_privilege('autopilot_gmail', c.oid, 'UPDATE'))`,
      );
      expect(seq.rows).toEqual([]);
      const schema = await q(
        `SELECT n.nspname AS s, has_schema_privilege('autopilot_gmail', n.oid, 'USAGE') AS u,
                has_schema_privilege('autopilot_gmail', n.oid, 'CREATE') AS c
           FROM pg_namespace n WHERE n.nspname = 'public'`,
      );
      expect(schema.rows).toEqual([{ s: 'public', u: true, c: false }]);
    });

    it('definer functions it may execute', async () => {
      const { rows } = await q(
        `SELECT p.oid::regprocedure::text AS f
           FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace AND n.nspname = 'public'
          WHERE p.prosecdef AND has_function_privilege('autopilot_gmail', p.oid, 'EXECUTE')
          ORDER BY 1`,
      );
      expect(rows.map((r) => r['f'])).toEqual([...FUNCTIONS].sort());
    });

    it('policies that apply to it, and none on any other table', async () => {
      const { rows } = await q(
        `SELECT tablename || '.' || policyname || ' ' || cmd AS p FROM pg_policies
          WHERE 'autopilot_gmail' = ANY(roles) OR 'public' = ANY(roles) ORDER BY 1`,
      );
      expect(rows.map((r) => r['p'])).toEqual(POLICIES);
    });

    it('role attributes and memberships', async () => {
      const role = await q(
        `SELECT rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolreplication
           FROM pg_roles WHERE rolname = 'autopilot_gmail'`,
      );
      expect(role.rows[0]).toEqual({
        rolcanlogin: false,
        rolsuper: false,
        rolcreatedb: false,
        rolcreaterole: false,
        rolbypassrls: false,
        rolreplication: false,
      });
      // It is a member of nothing, so it inherits nothing.
      const up = await q(
        `SELECT g.rolname AS g FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member
           JOIN pg_roles g ON g.oid = m.roleid WHERE r.rolname = 'autopilot_gmail'`,
      );
      expect(up.rows).toEqual([]);
      // Its only member is the Gmail service login (throwaway t_* logins of this suite aside), and the login is a member of it and (until the
      // contract step) autopilot_worker, never of another group.
      const members = await q(
        `SELECT r.rolname AS m FROM pg_auth_members am JOIN pg_roles r ON r.oid = am.member
           JOIN pg_roles g ON g.oid = am.roleid WHERE g.rolname = 'autopilot_gmail'
            AND r.rolname !~ '^t_'`,
      );
      expect(members.rows.map((r) => r['m'])).toEqual(['autopilot_gmail_login']);
      const login = await q(
        `SELECT g.rolname AS g FROM pg_auth_members am JOIN pg_roles r ON r.oid = am.member
           JOIN pg_roles g ON g.oid = am.roleid WHERE r.rolname = 'autopilot_gmail_login' ORDER BY 1`,
      );
      expect(login.rows.map((r) => r['g'])).toEqual(['autopilot_gmail', 'autopilot_worker']);
    });

    it('the login can become autopilot_gmail but no other group but autopilot_worker', async () => {
      const c = await tdb.pool.connect();
      try {
        const attempt = async (role: string): Promise<string | null> => {
          await c.query('BEGIN');
          await c.query('SET SESSION AUTHORIZATION autopilot_gmail_login');
          const code = await sqlState(c, `SET ROLE ${role}`);
          await c.query('RESET SESSION AUTHORIZATION');
          await c.query('ROLLBACK');
          return code;
        };
        expect(await attempt('autopilot_gmail')).toBeNull();
        for (const other of [
          'autopilot_app',
          'autopilot_ops',
          'autopilot_support',
          'autopilot_breakglass',
          'autopilot_analytics',
          'autopilot_migrator',
          'autopilot_privacy_login',
        ])
          expect(await attempt(other), other).toBe('42501');
      } finally {
        c.release();
      }
    });
  });
});
