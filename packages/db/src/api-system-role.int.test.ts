/**
 * T-702 follow-up: the API login's system-scope role (`autopilot_api_system`, migration 0084).
 *
 * `autopilot_app_login` is a member of `autopilot_app` only (0057), so `withSystemTx`'s
 * `SET ROLE autopilot_worker` failed with 42501 on RDS (superuser tests hid it). Making the API a
 * worker member was rejected: `app.system_scope` is caller-settable, so it would hand the API every
 * worker scope. Instead the API login holds a NOLOGIN group whose policies name only the scopes in
 * API_SYSTEM_SCOPES, and `withSystemTx` refuses any other scope for that role before any SQL.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, createPool } from './client.js';
import { SYSTEM_SCOPES } from './scopes.js';
import { API_SYSTEM_SCOPES, SYSTEM_ROLE_SCOPES, SYSTEM_TX_ROLES, TenantScopeError } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from './__tests__/db.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
describe.skipIf(DATABASE_URL === undefined)('autopilot_api_system', () => {
  let tdb: TestDatabase;
  const user = randomUUID();
  beforeAll(async () => {
    tdb = await createTestDatabase();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      'wos_api_system',
      'api-system@example.test',
    ]);
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('the role is a closed NOLOGIN group with no BYPASSRLS that owns nothing', async () => {
    const r = await tdb.pool.query<{
      rolcanlogin: boolean;
      rolbypassrls: boolean;
      rolsuper: boolean;
    }>(
      `SELECT rolcanlogin, rolbypassrls, rolsuper FROM pg_roles WHERE rolname = 'autopilot_api_system'`,
    );
    expect(r.rows).toEqual([{ rolcanlogin: false, rolbypassrls: false, rolsuper: false }]);
    const owned = await tdb.pool.query(
      `SELECT 1 FROM pg_class c JOIN pg_roles o ON o.oid = c.relowner WHERE o.rolname = 'autopilot_api_system'
       UNION ALL SELECT 1 FROM pg_proc p JOIN pg_roles o ON o.oid = p.proowner WHERE o.rolname = 'autopilot_api_system'`,
    );
    expect(owned.rows).toEqual([]);
  });

  it('the app login holds it with INHERIT FALSE and SET TRUE; the real login has the same grant', async () => {
    const r = await tdb.pool.query<{
      member: string;
      inherit_option: boolean;
      set_option: boolean;
    }>(
      `SELECT m.rolname AS member, am.inherit_option, am.set_option
         FROM pg_auth_members am
         JOIN pg_roles g ON g.oid = am.roleid
         JOIN pg_roles m ON m.oid = am.member
        WHERE g.rolname = 'autopilot_api_system' ORDER BY 1`,
    );
    const real = r.rows.find((x) => x.member === 'autopilot_app_login');
    expect(real).toEqual({
      member: 'autopilot_app_login',
      inherit_option: false,
      set_option: true,
    });
    for (const row of r.rows) {
      expect(row.inherit_option).toBe(false);
      expect(row.set_option).toBe(true);
    }
    const worker = await tdb.pool.query(
      `SELECT 1 FROM pg_auth_members am JOIN pg_roles g ON g.oid = am.roleid JOIN pg_roles m ON m.oid = am.member
        WHERE g.rolname = 'autopilot_worker' AND m.rolname = 'autopilot_app_login'`,
    );
    expect(worker.rows).toEqual([]);
  });

  it('the api login cannot SET ROLE autopilot_worker, and can SET ROLE autopilot_api_system', async () => {
    const pool = createPool({ connectionString: await tdb.loginUrl('app'), max: 1 });
    try {
      await expect(pool.query('SET ROLE autopilot_worker')).rejects.toMatchObject({
        code: '42501',
      });
      await pool.query('SET ROLE autopilot_api_system');
      const r = await pool.query<{ current_user: string }>('SELECT current_user');
      expect(r.rows[0]?.current_user).toBe('autopilot_api_system');
    } finally {
      await pool.end();
    }
  });

  it('every policy TO autopilot_api_system names only scopes on the API allow-list', async () => {
    const r = await tdb.pool.query<{ tablename: string; policyname: string; expr: string }>(
      `SELECT tablename, policyname, coalesce(qual,'') || ' ' || coalesce(with_check,'') AS expr
         FROM pg_policies WHERE 'autopilot_api_system' = ANY (roles)`,
    );
    expect(r.rows.length).toBeGreaterThan(0);
    const allScopes = Object.keys(SYSTEM_SCOPES);
    for (const row of r.rows) {
      const named = allScopes.filter((s) => new RegExp(`'${s}'`).test(row.expr));
      for (const s of named)
        expect(
          (API_SYSTEM_SCOPES as readonly string[]).includes(s),
          `${row.tablename}.${row.policyname} names ${s}`,
        ).toBe(true);
      // A policy that checks no scope would apply to every scope the role may set.
      expect(
        named.length > 0 || /app_current_system_scope\(\)\s+IN\b/i.test(row.expr),
        `${row.tablename}.${row.policyname} must name a scope`,
      ).toBe(true);
    }
  });

  it('the TS allow-list is closed: a worker-only scope is refused before any SQL', async () => {
    expect(SYSTEM_TX_ROLES).toEqual([
      'autopilot_worker',
      'autopilot_api_system',
      'autopilot_gmail',
    ]);
    expect(SYSTEM_ROLE_SCOPES.autopilot_worker).toBeNull();
    for (const scope of API_SYSTEM_SCOPES) expect(scope in SYSTEM_SCOPES).toBe(true);
    const data = await loginDataAccess(tdb, 'app');
    try {
      for (const scope of ['retention_purge', 'deletion_scheduler', 'outbox_drain'] as const) {
        await expect(
          data.withSystemTx({ scope, reason: 'x', trace: testTraceOrigin() }, () =>
            Promise.reject(new Error('callback must not run')),
          ),
        ).rejects.toBeInstanceOf(TenantScopeError);
      }
    } finally {
      await data.close();
    }
  });

  it('even with a forged scope the api role sees nothing under worker-only scopes', async () => {
    // Bypass the TS allow-list the way a caller-settable GUC would: raw SQL on the api login.
    const pool = createPool({ connectionString: await tdb.loginUrl('app'), max: 1 });
    const db = createDatabase(pool);
    try {
      await tdb.pool.query(
        `INSERT INTO audit_events (user_id, actor, action, target_type, target_id, reason, trace_id, created_at)
         VALUES (NULL, 'system:x', 'old.event', 'x', 'x', 'x', 'b'||repeat('0',31), now() - interval '4 years')`,
      );
      for (const scope of ['retention_purge', 'deletion_scheduler', 'outbox_drain']) {
        const seen = await db.transaction(async (tx) => {
          await tx.execute(
            sql`SELECT set_config('role', 'autopilot_api_system', true), set_config('app.system_scope', ${scope}, true)`,
          );
          const a = await tx.execute(sql`SELECT count(*)::int AS n FROM audit_events`);
          const b = await tx.execute(sql`SELECT count(*)::int AS n FROM outbox`);
          return [a.rows[0]?.n, b.rows[0]?.n];
        });
        expect(seen, scope).toEqual([0, 0]);
        // The delete is refused outright (no DELETE grant) or removes nothing; both leave the row.
        await db
          .transaction(async (tx) => {
            await tx.execute(
              sql`SELECT set_config('role', 'autopilot_api_system', true), set_config('app.system_scope', ${scope}, true)`,
            );
            await tx.execute(
              sql`DELETE FROM audit_events WHERE created_at < now() - interval '3 years'`,
            );
          })
          .catch((err: unknown) => {
            expect((err as { cause?: { code?: string } }).cause?.code).toBe('42501');
          });
      }
      const left = await tdb.pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM audit_events WHERE action = 'old.event'`,
      );
      expect(left.rows[0]?.n).toBe(1);
    } finally {
      await pool.end();
    }
  });
});
