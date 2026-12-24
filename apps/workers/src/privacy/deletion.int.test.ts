/**
 * T-210 account deletion lifecycle on real Postgres (design section 6, tests 4-6): every
 * user-owned table is empty for the user afterwards, the other user is untouched, the proof and
 * the audit row survive, and a failing hook leaves the account intact.
 */
import { createWrappedKeyStore, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import {
  DeletionNotAllowedError,
  USER_OBJECT_PREFIXES,
  runAccountDeletion,
  type DeletionDeps,
} from './deletion.js';
import { createMemoryDeletionLedger } from './ledger.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
describe.skipIf(DATABASE_URL === undefined)('account deletion (T-210)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const a = randomUUID();
  const b = randomUUID();
  const erased: string[] = [];
  const hookCalls: string[] = [];
  const ledger = createMemoryDeletionLedger();

  const deps = (over: Partial<DeletionDeps> = {}): DeletionDeps => {
    const store = createWrappedKeyStore(data);
    return {
      data,
      keyring: { shred: (id) => store.destroy(id) },
      objects: {
        deleteByPrefix: (prefix) => {
          erased.push(prefix);
          return Promise.resolve(2);
        },
      },
      hooks: [
        {
          name: 'workos',
          run: (id) => {
            hookCalls.push(`workos:${id}`);
            return Promise.resolve();
          },
        },
        {
          name: 'stripe',
          run: (id) => {
            hookCalls.push(`stripe:${id}`);
            return Promise.resolve();
          },
        },
      ],
      ledger,
      ...over,
    };
  };

  const q = (text: string, params: unknown[] = []) => tdb.pool.query(text, params);
  const scheduled = async (
    userId: string,
    due = "now() - interval '1 minute'",
  ): Promise<string> => {
    const r = await q(
      `INSERT INTO deletion_requests (user_id, requested_at, scheduled_for, status)
       VALUES ($1, now(), (${due})::text, 'scheduled') RETURNING id`,
      [userId],
    );
    return (r.rows[0] as { id: string }).id;
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'privacy', { max: 4 });
    for (const id of [a, b]) {
      await q(
        `INSERT INTO users (id, workos_user_id, email, wrapped_dek) VALUES ($1,$2,$3, decode('aa','hex'))`,
        [id, `wos_${id}`, `${id}@example.test`],
      );
      await q(`INSERT INTO notifications (user_id, channel, kind) VALUES ($1,'email','x')`, [id]);
      await q(
        `INSERT INTO consents (user_id, purpose, policy_version, granted, granted_at, ip_hash)
         VALUES ($1,'tos','v1', true, now(), decode('bb','hex'))`,
        [id],
      );
      await q(
        `INSERT INTO audit_events (user_id, actor, action) VALUES ($1,'user','login.success')`,
        [id],
      );
    }
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('a failing hook blocks the database step and leaves the account intact', async () => {
    const requestId = await scheduled(a);
    const failing = deps({
      hooks: [
        {
          name: 'workos',
          run: () => Promise.reject(new Error('provider down')),
        },
      ],
    });
    await expect(runAccountDeletion(failing, a, requestId)).rejects.toThrow('provider down');
    expect(
      (await q('SELECT wrapped_dek IS NOT NULL AS has FROM users WHERE id = $1', [a])).rows,
    ).toEqual([{ has: true }]);
    expect(
      (await q('SELECT status FROM deletion_requests WHERE id = $1', [requestId])).rows,
    ).toEqual([{ status: 'running' }]);
    expect(erased).toEqual([]);
    expect(ledger.entries.size).toBe(0);

    // The retry (DBOS would re-run the step) succeeds from the running state.
    const proof = await runAccountDeletion(deps(), a, requestId);
    expect(proof.hooks.map((h) => h.name)).toEqual(['workos', 'stripe']);
    expect(proof.objectsDeleted).toBe(2 * USER_OBJECT_PREFIXES.length);
    // Only a completed deletion reaches the ledger, which lives outside the database.
    expect([...ledger.entries.values()]).toEqual([
      { userId: a, requestId, completedAt: expect.any(String) as string },
    ]);
  });

  it('leaves no row or object for the user and keeps only the proof allowlist', async () => {
    expect(erased.sort()).toEqual(USER_OBJECT_PREFIXES.map((p) => p.replace('{id}', a)).sort());
    expect((await q('SELECT 1 FROM users WHERE id = $1', [a])).rowCount).toBe(0);
    const tables = (
      await q(
        `SELECT table_name FROM information_schema.columns
         WHERE table_schema = 'public' AND column_name = 'user_id' ORDER BY table_name`,
      )
    ).rows.map((r) => (r as { table_name: string }).table_name);
    expect(tables.length).toBeGreaterThan(40);
    for (const t of tables) {
      const n = Number(
        (
          (await q(`SELECT count(*) AS n FROM "${t}" WHERE user_id = $1`, [a])).rows[0] as {
            n: string;
          }
        ).n,
      );
      // deletion_requests keeps the pseudonymous proof row (design 3.3).
      expect({ table: t, rows: n }).toEqual({ table: t, rows: t === 'deletion_requests' ? 1 : 0 });
    }
  });

  it('records the proof with a consent summary and no ip_hash, and the audit row survives', async () => {
    const row = (
      await q(
        `SELECT status, completed_at IS NOT NULL AS done, proof FROM deletion_requests WHERE user_id = $1`,
        [a],
      )
    ).rows[0] as { status: string; done: boolean; proof: Record<string, unknown> };
    expect(row.status).toBe('completed');
    expect(row.done).toBe(true);
    expect(JSON.stringify(row.proof)).not.toMatch(/ip_hash|ipHash/);
    expect(row.proof['consents']).toEqual([
      expect.objectContaining({ purpose: 'tos', policyVersion: 'v1', granted: true }),
    ]);
    const audit = await q(
      `SELECT user_id, target_type, target_id FROM audit_events WHERE action = 'account.delete.complete'`,
    );
    expect(audit.rows).toEqual([{ user_id: null, target_type: 'user', target_id: a }]);
  });

  it('does not touch the other user', async () => {
    expect((await q('SELECT 1 FROM users WHERE id = $1', [b])).rowCount).toBe(1);
    for (const t of ['notifications', 'consents', 'audit_events'])
      expect((await q(`SELECT 1 FROM "${t}" WHERE user_id = $1`, [b])).rowCount).toBe(1);
    expect(
      (await q('SELECT wrapped_dek IS NOT NULL AS has FROM users WHERE id = $1', [b])).rows,
    ).toEqual([{ has: true }]);
  });

  it('refuses to run inside the grace period and changes nothing', async () => {
    const requestId = await scheduled(b, "now() + interval '1 day'");
    await expect(runAccountDeletion(deps(), b, requestId)).rejects.toThrow('not due');
    expect(
      (await q('SELECT status FROM deletion_requests WHERE id = $1', [requestId])).rows,
    ).toEqual([{ status: 'scheduled' }]);
    expect((await q('SELECT 1 FROM users WHERE id = $1', [b])).rowCount).toBe(1);
    expect(erased.filter((p) => p.includes(b))).toEqual([]);
    expect(hookCalls.filter((h) => h.endsWith(b))).toEqual([]);
  });

  it('every table with a user_id column cascades from users, except the proof allowlist', async () => {
    const rows = (
      await q(`
        SELECT c.table_name FROM information_schema.columns c
        WHERE c.table_schema = 'public' AND c.column_name = 'user_id'
          AND NOT EXISTS (
            SELECT 1 FROM pg_constraint k
            WHERE k.contype = 'f' AND k.confdeltype = 'c'
              AND k.conrelid = format('public.%I', c.table_name)::regclass
              AND k.confrelid = 'public.users'::regclass)
        ORDER BY 1`)
    ).rows.map((r) => (r as { table_name: string }).table_name);
    expect(rows).toEqual(['deletion_requests']);
  });

  it('a cancel that commits while the lock waits on the row wins (no deletion)', async () => {
    const requestId = await scheduled(b);
    const client = await tdb.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`UPDATE deletion_requests SET status = 'cancelled' WHERE id = $1`, [
        requestId,
      ]);
      // The lock's UPDATE blocks on the uncommitted cancel, then re-evaluates its predicate.
      const racing = runAccountDeletion(deps(), b, requestId);
      const settled = racing.then(
        () => 'resolved',
        (e: unknown) => (e instanceof DeletionNotAllowedError ? e.message : 'other error'),
      );
      await new Promise((r) => setTimeout(r, 300));
      await client.query('COMMIT');
      expect(await settled).toBe('deletion request is cancelled');
    } finally {
      client.release();
    }
    expect((await q('SELECT 1 FROM users WHERE id = $1', [b])).rowCount).toBe(1);
    expect(
      (await q('SELECT status FROM deletion_requests WHERE id = $1', [requestId])).rows,
    ).toEqual([{ status: 'cancelled' }]);
  });

  it('refuses a cancelled request and a request for another user', async () => {
    const requestId = await scheduled(b);
    await q(`UPDATE deletion_requests SET status = 'cancelled' WHERE id = $1`, [requestId]);
    await expect(runAccountDeletion(deps(), b, requestId)).rejects.toBeInstanceOf(
      DeletionNotAllowedError,
    );
    const other = await scheduled(b);
    // An unknown user id cannot even open the scope transaction (audit FK); either way it fails.
    await expect(runAccountDeletion(deps(), randomUUID(), other)).rejects.toThrow();
    expect((await q('SELECT 1 FROM users WHERE id = $1', [b])).rowCount).toBe(1);
  });
});
