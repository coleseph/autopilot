/**
 * T-102 integration tests (real Postgres 16): withUserTx / withSystemTx,
 * cross-tenant isolation through the harness on every user-owned table, and
 * the RLS drift check.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, createPool, type Database } from './client.js';
import { findRlsDrift } from './drift.js';
import { runMigrations } from './migrate.js';
import {
  assertNotInDbTx,
  currentDbScope,
  TenantScopeError,
  withSystemTx,
  withSystemTxIfAny,
  withUserTx,
  type PollingTxRequest,
  type SystemTxRequest,
} from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';
import { loadRegister, NOT_IN_DRIZZLE } from './__tests__/register.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
const userTables = loadRegister()
  .filter((t) => !NOT_IN_DRIZZLE.has(t.name))
  .filter((t) => t.owner === 'user' || t.name === 'outbox')
  .map((t) => t.name);

function code(err: unknown): string | undefined {
  const e = err as { code?: string; cause?: { code?: string } };
  return e.code ?? e.cause?.code;
}

describe.skipIf(DATABASE_URL === undefined)('T-102 tenant isolation harness', () => {
  let tdb: TestDatabase;
  let db: Database;
  // System scopes run on the worker login: the app login cannot SET ROLE autopilot_worker.
  let wdb: Database;
  const a = randomUUID();
  const b = randomUUID();

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    wdb = await loginDatabase(tdb, 'worker');
    for (const [id, n] of [
      [a, 'a'],
      [b, 'b'],
    ] as const) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${n}`,
        `${n}@x.test`,
      ]);
      await tdb.pool.query("INSERT INTO profiles (user_id, name) VALUES ($1, 'p')", [id]);
      await tdb.pool.query(
        "INSERT INTO outbox (user_id, topic, payload, status) VALUES ($1, 't', '{}', 'pending')",
        [id],
      );
    }
  });
  afterAll(async () => {
    await tdb.drop();
  });

  describe('withUserTx', () => {
    it('sees only the named user’s rows', async () => {
      const rows = await withUserTx(db, a, (tx) => tx.execute(sql`SELECT user_id FROM profiles`));
      expect(rows.rows.map((r) => r['user_id'])).toEqual([a]);
    });

    it.each(userTables)('%s: user A cannot read or write user B’s rows (S1)', async (table) => {
      const owner = table === 'users' ? 'id' : 'user_id';
      const seen = await withUserTx(db, a, (tx) =>
        tx.execute(
          sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)} WHERE ${sql.identifier(owner)} = ${b}`,
        ),
      );
      expect(seen.rows[0]?.['n']).toBe(0);
      const write = withUserTx(db, a, (tx) =>
        tx.execute(
          sql`INSERT INTO ${sql.identifier(table)} (${sql.identifier(owner)}) VALUES (${b})`,
        ),
      );
      await expect(write.catch(code)).resolves.toBe('42501');
    });

    it('leaves nothing behind on the connection (transaction-local settings only)', async () => {
      const pool = createPool({
        connectionString: new URL(`/${tdb.name}`, DATABASE_URL).href,
        max: 1,
      });
      try {
        const single = createDatabase(pool);
        await withUserTx(single, a, (tx) => tx.execute(sql`SELECT 1`));
        const after = await pool.query<{ uid: string | null; role: string }>(
          "SELECT nullif(current_setting('app.user_id', true), '') AS uid, current_user AS role",
        );
        expect(after.rows[0]?.uid).toBeNull();
        expect(after.rows[0]?.role).not.toBe('autopilot_app');
      } finally {
        await pool.end();
      }
    });

    it('rejects a non-UUID user id and nested transactions', async () => {
      await expect(
        withUserTx(db, "x' OR true --", () => Promise.resolve(1)),
      ).rejects.toBeInstanceOf(TenantScopeError);
      await expect(
        withUserTx(db, a, () => withUserTx(db, b, () => Promise.resolve(1))),
      ).rejects.toBeInstanceOf(TenantScopeError);
    });

    it('exposes its scope so I/O helpers can refuse to run inside it', async () => {
      expect(currentDbScope()).toBeUndefined();
      expect(() => {
        assertNotInDbTx('fetch');
      }).not.toThrow();
      await withUserTx(db, a, () => {
        expect(currentDbScope()).toEqual({ kind: 'user', userId: a });
        expect(() => {
          assertNotInDbTx('fetch');
        }).toThrow(TenantScopeError);
        return Promise.resolve();
      });
    });
  });

  describe('withSystemTx (AC 2, S2)', () => {
    const base = { reason: 'test', trace: testTraceOrigin() };

    it('a user-subject scope must name the user, and then sees only that user', async () => {
      const missing = { scope: 'gmail_sync', ...base } as unknown as SystemTxRequest;
      await expect(withSystemTx(wdb, missing, () => Promise.resolve(1))).rejects.toBeInstanceOf(
        TenantScopeError,
      );
      const rows = await withSystemTx(wdb, { scope: 'gmail_sync', userId: b, ...base }, (tx) =>
        tx.execute(sql`SELECT user_id FROM profiles`),
      );
      expect(rows.rows.map((r) => r['user_id'])).toEqual([b]);
    });

    it('a subjectless scope cannot read user data, only its own policy’s rows', async () => {
      const result = await withSystemTx(wdb, { scope: 'outbox_drain', ...base }, async (tx) => ({
        profiles: (await tx.execute(sql`SELECT count(*)::int AS n FROM profiles`)).rows[0]?.['n'],
        users: (await tx.execute(sql`SELECT count(*)::int AS n FROM users`)).rows[0]?.['n'],
        outbox: (await tx.execute(sql`SELECT count(*)::int AS n FROM outbox`)).rows[0]?.['n'],
      }));
      expect(result).toEqual({ profiles: 0, users: 0, outbox: 2 });
    });

    it('withSystemTxIfAny (T-711): only polling scopes, audited only when rows were touched', async () => {
      const audits = async () =>
        (
          await tdb.pool.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM audit_events WHERE action = 'system_scope.use' AND reason LIKE 'poll%'",
          )
        ).rows[0]?.n;
      const poll = { scope: 'outbox_drain' as const, reason: 'poll', trace: testTraceOrigin() };
      await withSystemTxIfAny(
        wdb,
        poll,
        () => Promise.resolve([]),
        (r) => r.length,
      );
      expect(await audits()).toBe(0);
      await withSystemTxIfAny(
        wdb,
        poll,
        () => Promise.resolve([1, 2]),
        (r) => r.length,
      );
      expect(
        (await tdb.pool.query("SELECT reason FROM audit_events WHERE reason LIKE 'poll%'")).rows,
      ).toEqual([{ reason: 'poll (2 rows)' }]);
      // Any other scope is refused at runtime too (the type already rejects it).
      for (const scope of ['gmail_sync', 'retention_purge', 'ops_switch', 'llm_ledger_shared']) {
        const other = { ...poll, scope } as unknown as PollingTxRequest;
        await expect(
          withSystemTxIfAny(
            wdb,
            other,
            () => Promise.resolve([]),
            () => 0,
          ),
        ).rejects.toBeInstanceOf(TenantScopeError);
      }
      expect(await audits()).toBe(1);
    });

    it('cross-user policies apply only to their own scope', async () => {
      const ledger = withSystemTx(wdb, { scope: 'outbox_drain', ...base }, (tx) =>
        tx.execute(sql`INSERT INTO llm_calls (route, model) VALUES ('enrich', 'sonnet')`),
      );
      await expect(ledger.catch(code)).resolves.toBe('42501');
      await withSystemTx(wdb, { scope: 'llm_ledger_shared', ...base }, (tx) =>
        tx.execute(sql`INSERT INTO llm_calls (route, model) VALUES ('enrich', 'sonnet')`),
      );
      const drainOutside = await withSystemTx(
        wdb,
        { scope: 'gmail_sync', userId: a, ...base },
        (tx) => tx.execute(sql`SELECT count(*)::int AS n FROM outbox`),
      );
      expect(drainOutside.rows[0]?.['n']).toBe(1);
    });

    it('every use writes an audit event, with the user when there is one', async () => {
      const before = await tdb.pool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM audit_events WHERE action = 'system_scope.use'",
      );
      const t9 = testTraceOrigin();
      const t10 = testTraceOrigin();
      await withSystemTx(wdb, { scope: 'matching', userId: a, reason: 'rank', trace: t9 }, () =>
        Promise.resolve(),
      );
      await withSystemTx(wdb, { scope: 'outbox_drain', reason: 'drain', trace: t10 }, () =>
        Promise.resolve(),
      );
      const rows = await tdb.pool.query<{
        user_id: string | null;
        actor: string;
        trace_id: string;
      }>(
        "SELECT user_id, actor, trace_id FROM audit_events WHERE action = 'system_scope.use' AND trace_id = ANY($1) ORDER BY actor",
        [[t9.traceId, t10.traceId]],
      );
      expect(rows.rows).toEqual([
        { user_id: a, actor: 'system:matching', trace_id: t9.traceId },
        { user_id: null, actor: 'system:outbox_drain', trace_id: t10.traceId },
      ]);
      expect(
        (
          await tdb.pool.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM audit_events WHERE action = 'system_scope.use'",
          )
        ).rows[0]?.n,
      ).toBe((before.rows[0]?.n ?? 0) + 2);
    });

    it('rejects unknown scopes, missing reasons, and a user on a subjectless scope', async () => {
      const bad = [
        { scope: 'everything', ...base },
        { scope: 'matching', userId: a, reason: ' ', trace: testTraceOrigin() },
        { scope: 'outbox_drain', userId: a, ...base },
      ] as unknown as SystemTxRequest[];
      for (const r of bad) {
        await expect(withSystemTx(wdb, r, () => Promise.resolve(1))).rejects.toBeInstanceOf(
          TenantScopeError,
        );
      }
    });

    it('deletion requests: the scheduler sees every user, account_deletion only its own user', async () => {
      for (const u of [a, b]) {
        await tdb.pool.query(
          "INSERT INTO deletion_requests (user_id, status) VALUES ($1, 'scheduled')",
          [u],
        );
      }
      const count = (tx: Parameters<Parameters<typeof withUserTx>[2]>[0]) =>
        tx.execute(sql`SELECT user_id FROM deletion_requests ORDER BY user_id`);
      const all = await withSystemTx(wdb, { scope: 'deletion_scheduler', ...base }, count);
      expect(all.rows.map((r) => r['user_id'])).toEqual([a, b].sort());
      const own = await withSystemTx(wdb, { scope: 'account_deletion', userId: a, ...base }, count);
      expect(own.rows.map((r) => r['user_id'])).toEqual([a]);
      const other = await withSystemTx(wdb, { scope: 'gmail_sync', userId: a, ...base }, count);
      expect(other.rows).toEqual([]);
      const write = withSystemTx(wdb, { scope: 'account_deletion', userId: a, ...base }, (tx) =>
        tx.execute(sql`UPDATE deletion_requests SET status = 'completed' WHERE user_id = ${b}`),
      );
      expect((await write).rowCount).toBe(0);
    });

    it('users cannot see system events (user_id NULL) in their audit trail', async () => {
      const n = await withUserTx(db, a, (tx) =>
        tx.execute(sql`SELECT count(*)::int AS n FROM audit_events WHERE user_id IS NULL`),
      );
      expect(n.rows[0]?.['n']).toBe(0);
    });
  });

  describe('RLS drift test (AC 1)', () => {
    it('the migrated schema has no drift', async () => {
      const client = await tdb.pool.connect();
      try {
        expect(await findRlsDrift(client)).toEqual([]);
      } finally {
        client.release();
      }
    });

    it('fails on a user table added without a policy, and on a permissive policy', async () => {
      const client = await tdb.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('CREATE TABLE sneaky (id uuid PRIMARY KEY, user_id uuid)');
        await client.query('GRANT SELECT ON sneaky TO autopilot_app');
        await client.query(
          'CREATE POLICY open_door ON profiles FOR SELECT TO autopilot_app USING (true)',
        );
        await client.query(
          'CREATE POLICY analytics_write ON matches FOR UPDATE TO autopilot_analytics USING (true)',
        );
        expect(await findRlsDrift(client)).toEqual([
          { table: 'matches', problem: 'analytics policy analytics_write allows UPDATE' },
          {
            table: 'profiles',
            problem: 'policy open_door is not tied to the user or a system scope',
          },
          { table: 'sneaky', problem: 'app role has privileges but no user-isolation policy' },
          { table: 'sneaky', problem: 'row-level security is not enabled' },
          { table: 'sneaky', problem: 'row-level security is not forced' },
        ]);
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    });

    it('migrations stay idempotent with the T-102 migration', async () => {
      await runMigrations(tdb.pool);
    });
  });
});
