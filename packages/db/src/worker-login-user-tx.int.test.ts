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
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, createPool } from './client.js';
import { withSystemTx, withUserTx } from './tx.js';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';

const LOGINS = ['autopilot_worker_login', 'autopilot_privacy_login'] as const;

describe.skipIf(DATABASE_URL === undefined)(
  'worker user transactions as the real login roles',
  () => {
    let tdb: TestDatabase;
    const user = randomUUID();
    const password = `pw_${randomUUID().replaceAll('-', '')}`;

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
        await tdb.pool.query(`ALTER ROLE ${login} PASSWORD '${password}'`);
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        user,
        'wos_worker_login',
        'worker-login@example.test',
      ]);
    });
    afterAll(async () => {
      await tdb.drop();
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

        it('runs a system transaction (control)', async () => {
          const pool = asLogin(login);
          try {
            const rows = await withSystemTx(
              createDatabase(pool),
              { scope: 'job_scheduler', reason: 'login role test', traceId: 'trace-login' },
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
            await withUserTx(db, user, async (tx) => {
              await tx.execute(
                sql`INSERT INTO profiles (user_id, name) VALUES (${user}, 'Worker login')`,
              );
            });
            const names = await withUserTx(db, user, async (tx) =>
              (await tx.execute(sql`SELECT name FROM profiles`)).rows.map(
                (r) => (r as { name: string }).name,
              ),
            );
            expect(names).toContain('Worker login');
          } finally {
            await pool.end();
          }
        });
      });
    }
  },
);
