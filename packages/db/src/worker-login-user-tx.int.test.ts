/**
 * T-702 follow-up (launch blocker): worker user transactions under the real login roles.
 *
 * `autopilot_worker_login` and `autopilot_privacy_login` are members of `autopilot_worker` only
 * (migration 0057). Every other integration test connects as a superuser, which may set any role
 * and bypasses RLS, so a worker `withUserTx` that does `set_config('role', 'autopilot_app')` passed
 * in CI and would fail on RDS with "permission denied to set role". These tests connect through a
 * real NOSUPERUSER login, the way the deployed workers do.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, createPool } from './client.js';
import { withGlobalReadTx, withSystemTx, withUserTx } from './tx.js';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
/** The deployed worker logins (migration 0057); each is a member of autopilot_worker only. */
const REAL_LOGINS = ['autopilot_worker_login', 'autopilot_privacy_login'] as const;

describe.skipIf(DATABASE_URL === undefined)(
  'worker user transactions as the real login roles',
  () => {
    let tdb: TestDatabase;
    const user = randomUUID();
    const password = `pw_${randomUUID().replaceAll('-', '')}`;
    // Shared clusters run other suites that assert the real logins have no password, so each test
    // login is a throwaway role with the same shape as the real one: NOSUPERUSER NOBYPASSRLS, a
    // member of autopilot_worker only (asserted against the real role below).
    const suffix = randomUUID().replaceAll('-', '').slice(0, 10);
    const LOGINS = REAL_LOGINS.map((real) => `${real}_t${suffix}`);

    function asLogin(login: string): pg.Pool {
      const url = new URL(DATABASE_URL as string);
      url.pathname = `/${tdb.name}`;
      url.username = login;
      url.password = password;
      return createPool({ connectionString: url.href, max: 2 });
    }

    beforeAll(async () => {
      tdb = await createTestDatabase();
      for (const login of LOGINS)
        await tdb.pool.query(
          `CREATE ROLE ${login} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS INHERIT IN ROLE autopilot_worker PASSWORD '${password}'`,
        );
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        user,
        'wos_worker_login',
        'worker-login@example.test',
      ]);
    });
    afterAll(async () => {
      await tdb.drop();
      const admin = new pg.Client({ connectionString: DATABASE_URL });
      await admin.connect();
      for (const login of LOGINS) await admin.query(`DROP ROLE IF EXISTS ${login}`);
      await admin.end();
    });

    it('models the real logins: each is a member of autopilot_worker and nothing else', async () => {
      const r = await tdb.pool.query<{ login: string; groups: string[] }>(
        `SELECT m.rolname AS login, array_agg(g.rolname::text ORDER BY g.rolname)::text[] AS groups
           FROM pg_auth_members am
           JOIN pg_roles m ON m.oid = am.member
           JOIN pg_roles g ON g.oid = am.roleid
          WHERE m.rolname = ANY($1) GROUP BY m.rolname`,
        [REAL_LOGINS],
      );
      for (const row of r.rows) expect(row.groups).toEqual(['autopilot_worker']);
      expect(r.rows.map((x) => x.login).sort()).toEqual([...REAL_LOGINS].sort());
    });

    for (const login of LOGINS) {
      describe(login, () => {
        it('is not a superuser and cannot bypass RLS', async () => {
          const pool = asLogin(login);
          try {
            const r = await pool.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
              'SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user',
            );
            expect(r.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
          } finally {
            await pool.end();
          }
        });

        it('refuses a role outside the closed list', async () => {
          const pool = asLogin(login);
          try {
            await expect(
              withUserTx(
                createDatabase(pool),
                user,
                () => Promise.resolve(1),
                'autopilot_support' as never,
              ),
            ).rejects.toThrow(/not a user transaction role/);
          } finally {
            await pool.end();
          }
        });

        it('runs a read-only global read transaction as the worker role', async () => {
          const pool = asLogin(login);
          try {
            const rows = await withGlobalReadTx(
              createDatabase(pool),
              async (tx) => (await tx.execute(sql`SELECT key FROM feature_flags`)).rows,
              'autopilot_worker',
            );
            expect(Array.isArray(rows)).toBe(true);
            await expect(
              withGlobalReadTx(createDatabase(pool), () => Promise.resolve(1)),
            ).rejects.toMatchObject({ cause: { code: '42501' } });
          } finally {
            await pool.end();
          }
        });

        it('runs a system transaction (control)', async () => {
          const pool = asLogin(login);
          try {
            const rows = await withSystemTx(
              createDatabase(pool),
              { scope: 'job_scheduler', reason: 'login role test', trace: testTraceOrigin() },
              async (tx) => (await tx.execute(sql`SELECT 1 AS one`)).rows,
            );
            expect(rows).toHaveLength(1);
          } finally {
            await pool.end();
          }
        });

        it('runs a user transaction with an RLS read and write', async () => {
          const pool = asLogin(login);
          try {
            const db = createDatabase(pool);
            await withUserTx(
              db,
              user,
              async (tx) => {
                await tx.execute(
                  sql`INSERT INTO profiles (user_id, name) VALUES (${user}, ${login})`,
                );
              },
              'autopilot_worker',
            );
            const names = await withUserTx(
              db,
              user,
              async (tx) =>
                (await tx.execute(sql`SELECT name FROM profiles`)).rows.map(
                  (r) => (r as { name: string }).name,
                ),
              'autopilot_worker',
            );
            // RLS still holds: another user sees none of those rows.
            const other = await withUserTx(
              db,
              randomUUID(),
              async (tx) => (await tx.execute(sql`SELECT name FROM profiles`)).rows.length,
              'autopilot_worker',
            );
            expect(other).toBe(0);
            expect(names).toContain(login);
          } finally {
            await pool.end();
          }
        });
      });
    }
  },
);
