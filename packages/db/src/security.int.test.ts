/**
 * T-101 integration tests against real Postgres 16 + pgvector (DATABASE_URL).
 * AC (1) RLS enabled and forced on every user-owned table, (2) application_events
 * rejects UPDATE/DELETE, (3) migrations run from empty and are idempotent,
 * security S1-S4, and cross-user isolation.
 */
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from './migrate.js';
import {
  asRole,
  createTestDatabase,
  DATABASE_URL,
  sqlState,
  type TestDatabase,
} from './__tests__/db.js';
import {
  APPEND_ONLY,
  analyticsMayRead,
  loadRegister,
  NOT_IN_DRIZZLE,
} from './__tests__/register.js';

const register = loadRegister().filter((t) => !NOT_IN_DRIZZLE.has(t.name));
const userTables = register.filter((t) => t.owner === 'user' || t.name === 'outbox');
const RLS_DENIED = '42501';

describe.runIf(DATABASE_URL === undefined && process.env['CI'] === 'true')('database', () => {
  it('DATABASE_URL must be set in CI', () => {
    expect(DATABASE_URL).toBeDefined();
  });
});

describe.skipIf(DATABASE_URL === undefined)('T-101 schema and security', () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  const userA = randomUUID();
  const userB = randomUUID();
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    db = await createTestDatabase();
    pool = db.pool;
    await seed(pool, userA, userB, ids);
  });
  afterAll(async () => {
    await db.drop();
  });

  describe('migrations (AC 3)', () => {
    it('ran forward from empty and re-running applies nothing', async () => {
      const before = await pool.query(
        'SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations',
      );
      await runMigrations(pool);
      const after = await pool.query('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations');
      expect(after.rows[0]).toEqual(before.rows[0]);
      expect((before.rows[0] as { n: number }).n).toBeGreaterThanOrEqual(3);
    });

    it('generates UUID v7 primary keys', async () => {
      const { rows } = await pool.query<{ id: string }>(
        'SELECT uuid_generate_v7()::text AS id FROM generate_series(1, 3)',
      );
      for (const { id } of rows)
        expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-/);
    });
  });

  describe('row-level security (AC 1)', () => {
    it.each(userTables.map((t) => t.name))(
      '%s has RLS enabled and forced with a user policy',
      async (name) => {
        const { rows } = await pool.query<{ rls: boolean; force: boolean }>(
          'SELECT relrowsecurity AS rls, relforcerowsecurity AS force FROM pg_class WHERE oid = $1::regclass',
          [name],
        );
        expect(rows[0]).toEqual({ rls: true, force: true });
        const policies = await pool.query<{ qual: string; roles: string[] }>(
          `SELECT qual, roles::text[] AS roles FROM pg_policies WHERE tablename = $1 AND 'autopilot_app' = ANY (roles)`,
          [name],
        );
        expect(policies.rows.length).toBe(1);
        expect(policies.rows[0]?.qual).toContain('app_current_user_id()');
      },
    );

    it.each(userTables.map((t) => t.name))(
      '%s: user B cannot insert a row owned by user A',
      async (name) => {
        const ownerCol = name === 'users' ? 'id' : 'user_id';
        const code = await asRole(pool, 'autopilot_app', userB, (c) =>
          sqlState(c, `INSERT INTO "${name}" ("${ownerCol}") VALUES ($1)`, [userA]),
        );
        expect(code).toBe(RLS_DENIED);
      },
    );

    it.each(userTables.map((t) => t.name))(
      '%s: user B reads none of user A’s rows',
      async (name) => {
        const ownerCol = name === 'users' ? 'id' : 'user_id';
        const n = await asRole(pool, 'autopilot_app', userB, async (c) => {
          const r = await c.query(
            `SELECT count(*)::int AS n FROM "${name}" WHERE "${ownerCol}" = $1`,
            [userA],
          );
          return (r.rows[0] as { n: number }).n;
        });
        expect(n).toBe(0);
      },
    );

    it('user A sees their own seeded rows; unset app.user_id sees nothing', async () => {
      const own = await asRole(pool, 'autopilot_app', userA, async (c) => {
        const r = await c.query('SELECT count(*)::int AS n FROM applications');
        return (r.rows[0] as { n: number }).n;
      });
      expect(own).toBe(1);
      const none = await asRole(pool, 'autopilot_app', null, async (c) => {
        const r = await c.query(
          'SELECT (SELECT count(*) FROM users) + (SELECT count(*) FROM applications) AS n',
        );
        return Number((r.rows[0] as { n: string }).n);
      });
      expect(none).toBe(0);
    });

    it('user B cannot update, delete or re-own user A’s rows', async () => {
      await asRole(pool, 'autopilot_app', userB, async (c) => {
        expect(
          (await c.query("UPDATE profiles SET name = 'x' WHERE user_id = $1", [userA])).rowCount,
        ).toBe(0);
        expect((await c.query('DELETE FROM profiles WHERE user_id = $1', [userA])).rowCount).toBe(
          0,
        );
        expect(
          (await c.query("UPDATE users SET display_name = 'x' WHERE id = $1", [userA])).rowCount,
        ).toBe(0);
        expect(
          await sqlState(c, 'UPDATE profiles SET user_id = $1 WHERE user_id = $2', [userA, userB]),
        ).toBe(RLS_DENIED);
      });
    });

    it('the worker role is isolated the same way', async () => {
      const n = await asRole(pool, 'autopilot_worker', userB, async (c) => {
        const r = await c.query('SELECT count(*)::int AS n FROM answers');
        return (r.rows[0] as { n: number }).n;
      });
      expect(n).toBe(0);
    });
  });

  describe('append-only tables (AC 2, S3)', () => {
    it.each(APPEND_ONLY)('%s rejects UPDATE, DELETE and TRUNCATE for every role', async (name) => {
      for (const role of ['autopilot_app', 'autopilot_worker'] as const) {
        await asRole(pool, role, userA, async (c) => {
          expect(await sqlState(c, `UPDATE "${name}" SET updated_at = now()`)).toBe(RLS_DENIED);
          expect(await sqlState(c, `DELETE FROM "${name}"`)).toBe(RLS_DENIED);
          expect(await sqlState(c, `TRUNCATE "${name}" CASCADE`)).toBe(RLS_DENIED);
        });
      }
      // Even the owner (no grant checks) is stopped by the trigger.
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        expect(await sqlState(c, `UPDATE "${name}" SET updated_at = now()`)).toBe(RLS_DENIED);
        expect(await sqlState(c, `DELETE FROM "${name}"`)).toBe(RLS_DENIED);
      } finally {
        await c.query('ROLLBACK');
        c.release();
      }
    });

    it('an application with events cannot be deleted', async () => {
      const code = await asRole(pool, 'autopilot_app', userA, (c) =>
        sqlState(c, 'DELETE FROM applications WHERE id = $1', [ids['application']]),
      );
      expect(code).not.toBeNull();
    });

    it('account deletion (worker deletes the users row) cascades through append-only tables', async () => {
      await asRole(pool, 'autopilot_worker', userA, async (c) => {
        expect((await c.query('DELETE FROM users WHERE id = $1', [userA])).rowCount).toBe(1);
        const r = await c.query(
          'SELECT (SELECT count(*) FROM application_events) + (SELECT count(*) FROM audit_events) AS n',
        );
        expect(Number((r.rows[0] as { n: string }).n)).toBe(0);
      });
    });

    it('the app role cannot delete users', async () => {
      const code = await asRole(pool, 'autopilot_app', userA, (c) =>
        sqlState(c, 'DELETE FROM users WHERE id = $1', [userA]),
      );
      expect(code).toBe(RLS_DENIED);
    });
  });

  describe('S3 answers stay encrypted (S2)', () => {
    it.each(['answers', 'profile_answer_overrides'])(
      '%s rejects a plaintext value for an S3 intent',
      async (t) => {
        await asRole(pool, 'autopilot_app', userA, async (c) => {
          const profile = t === 'profile_answer_overrides' ? ', profile_id' : '';
          const vals = t === 'profile_answer_overrides' ? ', $3' : '';
          const params =
            t === 'profile_answer_overrides'
              ? [userA, ids['s3Intent'], ids['profile']]
              : [userA, ids['s3Intent']];
          expect(
            await sqlState(
              c,
              `INSERT INTO ${t} (user_id, intent_id, value${profile}) VALUES ($1, $2, 'x'${vals})`,
              params,
            ),
          ).toBe('23514');
          expect(
            await sqlState(
              c,
              `INSERT INTO ${t} (user_id, intent_id, enc_value${profile}) VALUES ($1, $2, '\\x00'${vals})`,
              params,
            ),
            // T-202: S3 intents are account-only, so a profile override never holds ciphertext.
          ).toBe(t === 'profile_answer_overrides' ? '23514' : null);
        });
      },
    );

    it('a row cannot hold both value and enc_value', async () => {
      const code = await asRole(pool, 'autopilot_app', userA, (c) =>
        sqlState(
          c,
          "INSERT INTO answers (user_id, intent_id, value, enc_value) VALUES ($1, $2, 'x', '\\x00')",
          [userA, ids['s2Intent']],
        ),
      );
      expect(code).toBe('23514');
    });
  });

  describe('roles and grants (S4)', () => {
    it('no application role is superuser or bypasses RLS', async () => {
      const { rows } = await pool.query<{
        rolname: string;
        rolsuper: boolean;
        rolbypassrls: boolean;
      }>(
        "SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname LIKE 'autopilot\\_%' ORDER BY rolname",
      );
      expect(rows.map((r) => r.rolname)).toEqual([
        'autopilot_analytics',
        'autopilot_api_system',
        'autopilot_app',
        'autopilot_app_login',
        'autopilot_breakglass',
        'autopilot_breakglass_login',
        'autopilot_crawl_login',
        'autopilot_employer',
        'autopilot_employer_login',
        'autopilot_gmail',
        'autopilot_gmail_login',
        'autopilot_guest',
        'autopilot_listing',
        'autopilot_listing_login',
        'autopilot_mail_gate',
        'autopilot_mail_gate_login',
        'autopilot_migrator',
        'autopilot_ops',
        'autopilot_ops_login',
        'autopilot_privacy_login',
        'autopilot_public',
        'autopilot_public_login',
        'autopilot_start_count',
        'autopilot_support',
        'autopilot_support_login',
        'autopilot_verifier',
        'autopilot_verifier_login',
        'autopilot_worker',
        'autopilot_worker_login',
      ]);
      for (const r of rows) expect([r.rolsuper, r.rolbypassrls]).toEqual([false, false]);
    });

    it('analytics reads only S0/S1 non-free-text columns, never S2/S3, E/K/H/F or excluded tables', async () => {
      const failures: string[] = [];
      for (const t of register) {
        for (const col of t.cols) {
          const { rows } = await pool.query<{ ok: boolean }>(
            "SELECT has_column_privilege('autopilot_analytics', $1, $2, 'SELECT') AS ok",
            [t.name, col.name],
          );
          if (rows[0]?.ok !== analyticsMayRead(t, col)) failures.push(`${t.name}.${col.name}`);
        }
      }
      expect(failures).toEqual([]);
    });

    it('analytics cannot write and cannot read system tables', async () => {
      await asRole(pool, 'autopilot_analytics', null, async (c) => {
        expect(await sqlState(c, "INSERT INTO feature_flags (key) VALUES ('x')")).toBe(RLS_DENIED);
        expect(await sqlState(c, 'SELECT id FROM staff_users')).toBe(RLS_DENIED);
        expect(await sqlState(c, 'SELECT enc_value FROM answers')).toBe(RLS_DENIED);
        expect(await sqlState(c, 'SELECT email FROM users')).toBe(RLS_DENIED);
        expect(await sqlState(c, 'SELECT id FROM story_bank')).toBe(RLS_DENIED);
        expect(await sqlState(c, 'SELECT body FROM outbound_drafts')).toBe(RLS_DENIED);
        expect(await sqlState(c, 'SELECT id, state FROM applications')).toBeNull();
      });
    });

    it('the app role reads but cannot write global tables, and cannot touch system tables', async () => {
      await asRole(pool, 'autopilot_app', userB, async (c) => {
        expect(await sqlState(c, 'SELECT id FROM jobs LIMIT 1')).toBeNull();
        expect(await sqlState(c, "INSERT INTO job_sources (key, name) VALUES ('x', 'x')")).toBe(
          RLS_DENIED,
        );
        expect(await sqlState(c, 'SELECT id FROM staff_users')).toBe(RLS_DENIED);
        expect(await sqlState(c, 'SELECT id FROM deletion_requests')).toBe(RLS_DENIED);
      });
    });
  });

  describe('classification lives in the database (S1)', () => {
    it('every column carries its register class and flags as a comment, and nothing is unclassified', async () => {
      const { rows } = await pool.query<{
        table_name: string;
        column_name: string;
        comment: string | null;
      }>(
        `SELECT c.table_name, c.column_name,
                col_description(format('%I.%I', c.table_schema, c.table_name)::regclass, c.ordinal_position) AS comment
           FROM information_schema.columns c
          WHERE c.table_schema = 'public'
            AND c.table_name NOT IN (SELECT viewname FROM pg_views WHERE schemaname = 'public')`,
      );
      const actual = new Map(rows.map((r) => [`${r.table_name}.${r.column_name}`, r.comment]));
      const expected = new Map(
        register.flatMap((t) =>
          t.cols.map((c) => [`${t.name}.${c.name}`, `class=${c.cls} flags=${c.flags}`]),
        ),
      );
      expect(actual).toEqual(expected);
    });
  });
});

async function seed(
  pool: pg.Pool,
  a: string,
  b: string,
  ids: Record<string, string>,
): Promise<void> {
  const q = async (text: string, values: unknown[] = []) =>
    (await pool.query<{ id: string }>(text, values)).rows[0]?.id ?? '';
  for (const [id, n] of [
    [a, 'a'],
    [b, 'b'],
  ] as const) {
    await pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      id,
      `wos_${n}`,
      `${n}@example.test`,
    ]);
  }
  ids['s3Intent'] = await q(
    "INSERT INTO question_intents (key, version, label, sensitivity) VALUES ('eeo_race', 1, 'Race', 'S3') RETURNING id",
  );
  ids['s2Intent'] = await q(
    "INSERT INTO question_intents (key, version, label, sensitivity) VALUES ('salary', 1, 'Salary', 'S2') RETURNING id",
  );
  await q("INSERT INTO profiles (user_id, name) VALUES ($1, 'B main')", [b]);
  ids['profile'] = await q(
    "INSERT INTO profiles (user_id, name) VALUES ($1, 'Main') RETURNING id",
    [a],
  );
  await q(
    "INSERT INTO answers (user_id, intent_id, value, source) VALUES ($1, $2, '150000', 'user')",
    [a, ids['s2Intent']],
  );
  ids['application'] = await q(
    "INSERT INTO applications (user_id, profile_id, state, ats) VALUES ($1, $2, 'queued', 'greenhouse') RETURNING id",
    [a, ids['profile']],
  );
  await q(
    "INSERT INTO application_events (user_id, application_id, to_state, event, actor) VALUES ($1, $2, 'queued', 'queue', 'system')",
    [a, ids['application']],
  );
  await q("INSERT INTO audit_events (user_id, actor, action) VALUES ($1, 'system', 'seed')", [a]);
  await q(
    "INSERT INTO consents (user_id, purpose, policy_version, granted) VALUES ($1, 'tos', 'v1', true)",
    [a],
  );
  await q(
    "INSERT INTO application_snapshots (user_id, application_id, enc_answers, answers_digest) VALUES ($1, $2, '\\x01', 'd')",
    [a, ids['application']],
  );
}
