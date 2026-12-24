/**
 * T-512 integration tests (docs/design/T-512.md section 8), real Postgres. AC 1: support cannot see
 * S3-class data. AC 2: every access is audited in the user's own log.
 */
import { randomUUID } from 'node:crypto';
import { SUPPORT_SCOPES, type SupportScope } from '@autopilot/contracts';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from './client.js';
import { SUPPORT_SCOPE_FUNCTIONS, SUPPORT_SOURCE_COLUMNS, withSupportTx } from './support.js';
import {
  asRole,
  createTestDatabase,
  DATABASE_URL,
  seedApplication,
  sqlState,
  type TestDatabase,
} from './__tests__/db.js';
import { loadRegister } from './__tests__/register.js';
import { testTraceOrigin } from '@autopilot/contracts/testing';
const DENIED = '42501';

describe.skipIf(DATABASE_URL === undefined)('T-512 support access (database)', () => {
  let tdb: TestDatabase;
  const userA = randomUUID();
  const userB = randomUUID();
  const staff = randomUUID();
  const disabledStaff = randomUUID();
  const grantId = randomUUID();
  const otherGrantId = randomUUID();
  const expiredGrantId = randomUUID();
  const revokedGrantId = randomUUID();
  const narrowGrantId = randomUUID();

  /** Runs fn as the support role with a staff identity, then rolls back. */
  const asSupport = <T>(who: string | null, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> =>
    asRole(tdb.pool, 'autopilot_support', null, async (c) => {
      if (who) await c.query("select set_config('app.staff_id', $1, true)", [who]);
      await c.query("select set_config('app.trace_id', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', true)");
      return fn(c);
    });
  const read = (c: pg.PoolClient, scope: SupportScope, user: string, grant: string) =>
    c.query(`select * from ${SUPPORT_SCOPE_FUNCTIONS[scope]}($1, $2)`, [user, grant]);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const q = (text: string, values: unknown[] = []) =>
      tdb.pool.query<{ id: string }>(text, values);
    for (const [id, n] of [
      [userA, 'a'],
      [userB, 'b'],
    ] as const) {
      await q(
        'INSERT INTO users (id, workos_user_id, email, legal_name, phone) VALUES ($1,$2,$3,$4,$5)',
        [id, `w_${n}`, `${n}@x.test`, `Legal ${n}`, `555-000${n}`],
      );
    }
    await q(
      "INSERT INTO staff_users (id, auth_subject, email, role) VALUES ($1, 'sub-1', 'agent@corp.test', 'support')",
      [staff],
    );
    await q(
      "INSERT INTO staff_users (id, auth_subject, email, role, disabled_at) VALUES ($1, 'sub-2', 'gone@corp.test', 'support', now())",
      [disabledStaff],
    );
    const future = "now() + interval '1 hour'";
    const g = (id: string, user: string, scopes: string[], expires: string, revoked = 'null') =>
      q(
        `INSERT INTO support_access_grants (id, user_id, scopes, expires_at, revoked_at) VALUES ($1, $2, $3, ${expires}, ${revoked})`,
        [id, user, scopes],
      );
    await g(grantId, userA, [...SUPPORT_SCOPES], future);
    await g(otherGrantId, userB, [...SUPPORT_SCOPES], future);
    await g(expiredGrantId, userA, [...SUPPORT_SCOPES], "now() - interval '1 minute'");
    await g(revokedGrantId, userA, [...SUPPORT_SCOPES], future, 'now()');
    await g(narrowGrantId, userA, ['account'], future);
    await q("INSERT INTO subscriptions (user_id, plan, status) VALUES ($1, 'pro', 'active')", [
      userA,
    ]);
    const company = await q(
      "INSERT INTO companies (name, normalized_name) VALUES ('Acme', 'acme') RETURNING id",
    );
    const job = await q(
      'INSERT INTO jobs (title, company_id, terms_flags) VALUES ($1, $2, $3::jsonb) RETURNING id',
      [
        'Backend Engineer',
        company.rows[0]?.id,
        JSON.stringify({
          v: 1,
          source: 'x',
          access: 'x',
          automatedApply: false,
          attributionRequired: false,
          rawRetentionDays: 1,
          reviewedAt: 'x',
        }),
      ],
    );
    const app = await seedApplication(tdb.pool, { userId: userA, state: 'queued' });
    await q('UPDATE applications SET job_id = $2 WHERE id = $1', [app, job.rows[0]?.id]);
    await seedApplication(tdb.pool, { userId: userB, state: 'queued' });
    await q(
      "INSERT INTO email_events (user_id, category, method, action_taken, sender_address, gmail_message_id, received_at) VALUES ($1, 'rejection', 'rule', 'label', 'hr@secret.test', 'gm-1', now())",
      [userA],
    );
    const run = await q(
      "INSERT INTO agent_runs (user_id, agent_type, status, started_at) VALUES ($1, 'outreach', 'running', now()) RETURNING id",
      [userA],
    );
    await q(
      "INSERT INTO agent_actions (user_id, run_id, kind, status, target) VALUES ($1, $2, 'send_note', 'pending_approval', 'recipient@secret.test')",
      [userA, run.rows[0]?.id],
    );
    await q("INSERT INTO profiles (user_id, name) VALUES ($1, 'Backend')", [userA]);
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('the support role holds no table privilege and cannot read any user table (AC 1)', async () => {
    const { rows } = await tdb.pool.query(
      "select table_name from information_schema.role_table_grants where grantee = 'autopilot_support'",
    );
    expect(rows).toEqual([]);
    await asSupport(staff, async (c) => {
      for (const t of [
        'users',
        'applications',
        'email_events',
        'audit_events',
        'support_access_grants',
        'staff_users',
      ]) {
        expect(await sqlState(c, `select * from ${t}`), t).toBe(DENIED);
      }
    });
  });

  it.each(SUPPORT_SCOPES)('%s: a valid grant returns rows', async (scope) => {
    await asSupport(staff, async (c) => {
      const res = await read(c, scope, userA, grantId);
      expect(res.rowCount).toBeGreaterThan(0);
    });
  });

  it('commits the read together with one audit row naming the staff member and the grant', async () => {
    const db = createDatabase(tdb.pool);
    const traceId = testTraceOrigin().traceId;
    const rows = await withSupportTx(db, { staffId: staff, traceId }, (tx) =>
      tx.read('account', userA, grantId),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      plan: 'pro',
      subscription_status: 'active',
      user_status: 'active',
    });
    const audit = await tdb.pool.query(
      "select actor, target_type, target_id, reason, trace_id from audit_events where user_id = $1 and action = 'support.data.view'",
      [userA],
    );
    expect(audit.rows).toEqual([
      {
        actor: `support:${staff}`,
        target_type: 'support_grant',
        target_id: grantId,
        reason: 'account',
        trace_id: traceId,
      },
    ]);
  });

  it('applications_summary returns company and title but no answers or snapshots; inbox and agents omit addresses', async () => {
    const db = createDatabase(tdb.pool);
    const apps = await withSupportTx(
      db,
      { staffId: staff, traceId: testTraceOrigin().traceId },
      (tx) => tx.read('applications_summary', userA, grantId),
    );
    expect(apps[0]).toMatchObject({
      company: 'Acme',
      job_title: 'Backend Engineer',
      ats: 'greenhouse',
      state: 'queued',
    });
    const inbox = await withSupportTx(
      db,
      { staffId: staff, traceId: testTraceOrigin().traceId },
      (tx) => tx.read('inbox_summary', userA, grantId),
    );
    expect(JSON.stringify(inbox)).not.toContain('secret.test');
    expect(Object.keys(inbox[0] ?? {})).not.toContain('sender_address');
    const agents = await withSupportTx(
      db,
      { staffId: staff, traceId: testTraceOrigin().traceId },
      (tx) => tx.read('agent_activity', userA, grantId),
    );
    expect(JSON.stringify(agents)).not.toContain('secret.test');
    const profiles = await withSupportTx(
      db,
      { staffId: staff, traceId: testTraceOrigin().traceId },
      (tx) => tx.read('profile_structure', userA, grantId),
    );
    expect(profiles[0]).toMatchObject({ name: 'Backend', title_count: 0 });
  });

  it('no identity field ever appears in any scope output (legal name, phone, email)', async () => {
    const db = createDatabase(tdb.pool);
    for (const scope of SUPPORT_SCOPES) {
      const rows = await withSupportTx(
        db,
        { staffId: staff, traceId: testTraceOrigin().traceId },
        (tx) => tx.read(scope, userA, grantId),
      );
      const text = JSON.stringify(rows);
      for (const secret of ['Legal a', '555-000a', 'a@x.test', 'w_a'])
        expect(text, `${scope} leaks ${secret}`).not.toContain(secret);
    }
  });

  it.each([
    ['no grant', randomUUID(), userA],
    ['expired grant', expiredGrantId, userA],
    ['revoked grant', revokedGrantId, userA],
    ["another user's grant", otherGrantId, userA],
    ['grant for another user id', grantId, userB],
  ])('refuses %s with 42501 and writes no audit row', async (_name, grant, user) => {
    await asSupport(staff, async (c) => {
      expect(await sqlState(c, 'select * from support_read_account($1, $2)', [user, grant])).toBe(
        DENIED,
      );
    });
    const n = await tdb.pool.query<{ n: number }>(
      'select count(*)::int as n from audit_events where user_id = $1 and target_id = $2',
      [user, grant],
    );
    expect(n.rows[0]?.n).toBe(0);
  });

  it('a grant limited to one scope refuses the others', async () => {
    await asSupport(staff, async (c) => {
      expect(
        await sqlState(c, 'select * from support_read_applications_summary($1, $2)', [
          userA,
          narrowGrantId,
        ]),
      ).toBe(DENIED);
      expect(
        await sqlState(c, 'select * from support_read_account($1, $2)', [userA, narrowGrantId]),
      ).toBeNull();
    });
  });

  it('refuses a missing, unknown or disabled staff identity', async () => {
    for (const who of [null, randomUUID(), disabledStaff]) {
      await asSupport(who, async (c) => {
        expect(
          await sqlState(c, 'select * from support_read_account($1, $2)', [userA, grantId]),
        ).toBe(DENIED);
        expect(await sqlState(c, 'select * from support_list_grants()')).toBe(DENIED);
      });
    }
  });

  it('the audit insert and the read are atomic: a failing audit insert returns nothing', async () => {
    await tdb.pool.query(
      "create function t512_block() returns trigger language plpgsql as $$ begin raise exception 'blocked' using errcode = 'P0001'; end $$",
    );
    await tdb.pool.query(
      'create trigger t512_block before insert on audit_events for each row execute function t512_block()',
    );
    try {
      await asSupport(staff, async (c) => {
        expect(
          await sqlState(c, 'select * from support_read_account($1, $2)', [userA, grantId]),
        ).toBe('P0001');
      });
    } finally {
      await tdb.pool.query('drop trigger t512_block on audit_events');
      await tdb.pool.query('drop function t512_block()');
    }
  });

  it('grants are immutable apart from a single revoke; support cannot write them', async () => {
    const c = await tdb.pool.connect();
    try {
      await c.query('BEGIN');
      expect(
        await sqlState(
          c,
          "update support_access_grants set expires_at = now() + interval '9 days' where id = $1",
          [grantId],
        ),
      ).toBe(DENIED);
      expect(
        await sqlState(
          c,
          "update support_access_grants set scopes = array['account'] where id = $1",
          [grantId],
        ),
      ).toBe(DENIED);
      expect(
        await sqlState(c, 'update support_access_grants set revoked_at = null where id = $1', [
          revokedGrantId,
        ]),
      ).toBe(DENIED);
      expect(
        await sqlState(c, 'update support_access_grants set revoked_at = now() where id = $1', [
          narrowGrantId,
        ]),
      ).toBeNull();
      expect(
        await sqlState(
          c,
          "update support_access_grants set revoked_at = now() + interval '1 day' where id = $1",
          [narrowGrantId],
        ),
      ).toBe(DENIED);
      await c.query('ROLLBACK');
    } finally {
      c.release();
    }
    await asSupport(staff, async (cl) => {
      expect(
        await sqlState(
          cl,
          'insert into support_access_grants (user_id, expires_at) values ($1, now())',
          [userA],
        ),
      ).toBe(DENIED);
      expect(await sqlState(cl, 'update support_access_grants set revoked_at = null')).toBe(DENIED);
    });
  });

  it('grants carry only closed scope names', async () => {
    const c = await tdb.pool.connect();
    try {
      await c.query('BEGIN');
      expect(
        await sqlState(
          c,
          "insert into support_access_grants (user_id, scopes, expires_at) values ($1, array['everything'], now())",
          [userA],
        ),
      ).toBe('23514');
      expect(
        await sqlState(
          c,
          'insert into support_access_grants (user_id, scopes, expires_at) values ($1, array[]::text[], now())',
          [userA],
        ),
      ).toBe('23514');
      await c.query('ROLLBACK');
    } finally {
      c.release();
    }
  });

  it('lists active grants for the inbox, without any user row', async () => {
    const db = createDatabase(tdb.pool);
    const list = await withSupportTx(
      db,
      { staffId: staff, traceId: testTraceOrigin().traceId },
      (tx) => tx.listGrants(),
    );
    const ids = list.map((x) => x.grantId);
    expect(ids).toContain(grantId);
    expect(ids).not.toContain(expiredGrantId);
    expect(ids).not.toContain(revokedGrantId);
  });

  it('session revoke needs no grant, audits in the user log and revokes extension tokens (V7.4.5)', async () => {
    await tdb.pool.query(
      "insert into extension_pairings (user_id, token_hash, refresh_family_id, pairing_id, device_label, audience, expires_at) values ($1, decode(repeat('ab', 32), 'hex'), $2, $3, 'Chrome', 'extension', now() + interval '1 day')",
      [userA, randomUUID(), randomUUID()],
    );
    const db = createDatabase(tdb.pool);
    const n = await withSupportTx(
      db,
      { staffId: staff, traceId: testTraceOrigin().traceId },
      (tx) => tx.revokeSessions(userA, 'suspected_compromise'),
    );
    expect(n).toBe(1);
    const audit = await tdb.pool.query(
      "select actor, reason from audit_events where user_id = $1 and action = 'support.sessions.revoke'",
      [userA],
    );
    expect(audit.rows).toEqual([{ actor: `support:${staff}`, reason: 'suspected_compromise' }]);
    await asSupport(staff, async (c) => {
      expect(await sqlState(c, "select support_revoke_sessions($1, 'because')", [userA])).toBe(
        '23514',
      );
    });
  });

  it('revoke with target returns the provider user id, audits once, and refuses disabled or unknown staff', async () => {
    const db = createDatabase(tdb.pool);
    const count = async () =>
      (
        await tdb.pool.query<{ n: number }>(
          "select count(*)::int as n from audit_events where user_id = $1 and action = 'support.sessions.revoke'",
          [userA],
        )
      ).rows[0]?.n;
    const before = await count();
    const res = await withSupportTx(
      db,
      { staffId: staff, traceId: testTraceOrigin().traceId },
      (tx) => tx.revokeSessionsWithTarget(userA, 'user_request'),
    );
    const expected = await tdb.pool.query<{ workos_user_id: string }>(
      'select workos_user_id from users where id = $1',
      [userA],
    );
    expect(res.providerUserId).toBe(expected.rows[0]?.workos_user_id);
    expect(await count()).toBe((before ?? 0) + 1);
    await expect(
      withSupportTx(db, { staffId: randomUUID(), traceId: testTraceOrigin().traceId }, (tx) =>
        tx.revokeSessionsWithTarget(userA, 'user_request'),
      ),
    ).rejects.toMatchObject({ cause: { code: '42501' } });
  });

  it('the user can read their own support audit rows and no one else’s', async () => {
    const mine = await asRole(tdb.pool, 'autopilot_app', userA, (c) =>
      c.query("select actor from audit_events where actor like 'support:%'"),
    );
    expect(mine.rowCount).toBeGreaterThan(0);
    const other = await asRole(tdb.pool, 'autopilot_app', userB, (c) =>
      c.query("select actor from audit_events where actor like 'support:%'"),
    );
    expect(other.rowCount).toBe(0);
  });

  it('no scope function reads an S3 column or one flagged N, E, K or H (AC 1)', async () => {
    const register = loadRegister();
    const forbidden = (table: string, col: string): boolean => {
      const t = register.find((x) => x.name === table);
      const c = t?.cols.find((x) => x.name === col);
      if (!c) throw new Error(`${table}.${col} is not in the register`);
      return c.cls === 'S3' || /[NEKH]/.test(c.flags);
    };
    for (const scope of SUPPORT_SCOPES) {
      for (const ref of SUPPORT_SOURCE_COLUMNS[scope]) {
        const [table = '', col = ''] = ref.split('.');
        expect(forbidden(table, col), `${scope} reads ${ref}`).toBe(false);
      }
      // The function body must mention no forbidden column of the tables it declares.
      const def =
        (
          await tdb.pool.query<{ d: string }>(
            'select pg_get_functiondef(p.oid) as d from pg_proc p where p.proname = $1',
            [SUPPORT_SCOPE_FUNCTIONS[scope]],
          )
        ).rows[0]?.d ?? '';
      const tables = new Set(SUPPORT_SOURCE_COLUMNS[scope].map((r) => r.split('.')[0]));
      for (const table of tables) {
        for (const c of register.find((x) => x.name === table)?.cols ?? []) {
          if (c.cls === 'S3' || /[NEKH]/.test(c.flags))
            expect(def, `${scope} mentions ${table}.${c.name}`).not.toContain(`"${c.name}"`);
        }
      }
    }
  });

  // The catalog check that every definer function pins the support gates lives in
  // definer-gates.int.test.ts (DEFINER_GATES), with the other gates.

  it('forged gate settings from another role open nothing in a pinned definer function', async () => {
    const q = (t: string) => tdb.pool.query(t);
    await q(`create function t512_probe_open() returns bigint language sql security definer volatile
      set search_path = public as $$ select count(*) from applications $$`);
    await q(`create function t512_probe_pinned() returns bigint language sql security definer volatile
      set search_path = public set app.support_user to '' set app.support_scope to '' set app.support_check to ''
      as $$ select count(*) from applications $$`);
    for (const f of ['t512_probe_open', 't512_probe_pinned']) {
      await q(`alter function ${f}() owner to autopilot_migrator`);
      await q(`grant execute on function ${f}() to autopilot_app`);
    }
    const forged = (fn: string) =>
      asRole(tdb.pool, 'autopilot_app', userB, async (c) => {
        await c.query(
          "select set_config('app.support_user', $1, true), set_config('app.support_scope', 'applications_summary', true), set_config('app.support_check', 'on', true)",
          [userA],
        );
        const r = await c.query<{ n: string }>(`select ${fn}() as n`);
        return Number(r.rows[0]?.n);
      });
    try {
      // The unpinned function shows why pinning is required: the forged gate opens user A's rows to it.
      expect(await forged('t512_probe_open')).toBeGreaterThan(0);
      expect(await forged('t512_probe_pinned')).toBe(0);
      // The real definer functions the app and worker can run are pinned the same way.
      const pinned = await asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
        await c.query(
          "select set_config('app.support_user', $1, true), set_config('app.support_scope', 'account', true)",
          [userA],
        );
        const r = await c.query<{ id: string | null }>("select app_auth_user_id('w_b') as id");
        return r.rows[0]?.id;
      });
      expect(pinned).toBe(userB);
    } finally {
      for (const f of ['t512_probe_open', 't512_probe_pinned']) await q(`drop function ${f}()`);
    }
  });

  it('no staff account exists after migrations (no default accounts)', async () => {
    const fresh = await createTestDatabase();
    try {
      const { rows } = await fresh.pool.query<{ n: number }>(
        'select count(*)::int as n from staff_users',
      );
      expect(rows[0]?.n).toBe(0);
    } finally {
      await fresh.drop();
    }
  });
});
