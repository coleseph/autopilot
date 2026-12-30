/**
 * T-955, real Postgres: the approval row and its profile join rows are the user's own under RLS (app and
 * worker), a profile that is not the user's cannot be covered (composite FK), the guard trigger refuses
 * reactivating a withdrawn row with the old approval id, there is no delete grant, the worker can lock but
 * not rewrite the row, and the row lock serialises a withdrawal against a holder of the lock.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { SendScope } from '@autopilot/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DataAccessHandle } from './access.js';
import {
  existingCompanyIds,
  lockSendApproval,
  ownedProfileIds,
  readSendApproval,
  writeGrant,
  writeNarrow,
  writeWithdraw,
} from './send-approval.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  sqlState,
  type TestDatabase,
} from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('T-955 send approval storage', () => {
  let tdb: TestDatabase;
  let app: DataAccessHandle;
  let worker: DataAccessHandle;
  const a = randomUUID();
  const b = randomUUID();
  let pa1: string;
  let pa2: string;
  let pb: string;
  let company: string;
  const at = new Date('2026-12-26T01:00:00Z');

  const scope = (over: Partial<SendScope> = {}): SendScope => ({
    profileIds: [pa1],
    dailyLimit: 5,
    minFit: 70,
    excludedCompanyIds: [],
    answerGroups: ['contact', 'history'],
    ...over,
  });
  const grant = (approvalId: string, s: SendScope, version = 1) => ({
    approvalId,
    textVersion: version,
    scope: s,
    client: 'web' as const,
    at,
  });

  async function one(sql: string, values: unknown[] = []): Promise<string> {
    const r = await tdb.pool.query<{ id: string }>(sql, values);
    const row = r.rows[0];
    if (row === undefined) throw new Error('no row');
    return row.id;
  }

  beforeAll(async () => {
    tdb = await createTestDatabase();
    app = await loginDataAccess(tdb, 'app');
    worker = await loginDataAccess(tdb, 'worker');
    for (const [i, id] of [a, b].entries()) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `wos-${String(i)}-${id}`,
        `u${String(i)}-${id}@example.test`,
      ]);
    }
    const profile = (u: string, n: string) =>
      one('INSERT INTO profiles (user_id, name) VALUES ($1, $2) RETURNING id', [u, n]);
    pa1 = await profile(a, 'One');
    pa2 = await profile(a, 'Two');
    pb = await profile(b, 'Other');
    company = await one("INSERT INTO companies (name) VALUES ('Excluded Co') RETURNING id");
  });
  afterAll(async () => {
    await app.close();
    await worker.close();
    await tdb.drop();
  });

  it('reads as null until a grant, then returns the scope with the profiles from the join table', async () => {
    expect(await app.withUserTx(a, (tx) => readSendApproval(tx, a))).toBeNull();
    const id1 = randomUUID();
    await app.withUserTx(a, (tx) =>
      writeGrant(tx, a, grant(id1, scope({ profileIds: [pa1, pa2] }))),
    );
    const row = await app.withUserTx(a, (tx) => readSendApproval(tx, a));
    expect(row).toMatchObject({ approvalId: id1, status: 'active', textVersion: 1, grantedAt: at });
    expect(row?.scope.profileIds).toEqual([pa1, pa2].sort());
    expect(row?.scope.answerGroups).toEqual(['contact', 'history']);
  });

  it('is the user\u2019s own under RLS, for the app and the worker, and nobody else can write it', async () => {
    expect(await app.withUserTx(b, (tx) => readSendApproval(tx, a))).toBeNull();
    expect(await worker.withUserTx(b, (tx) => readSendApproval(tx, a))).toBeNull();
    expect((await worker.withUserTx(a, (tx) => readSendApproval(tx, a)))?.status).toBe('active');
    expect(await app.withUserTx(b, (tx) => writeWithdraw(tx, a, at))).toBe(false);
    expect((await app.withUserTx(a, (tx) => readSendApproval(tx, a)))?.status).toBe('active');
  });

  it('cannot cover another user\u2019s profile: the composite foreign key refuses it', async () => {
    await expect(
      app.withUserTx(b, (tx) =>
        writeGrant(tx, b, grant(randomUUID(), scope({ profileIds: [pa1] }))),
      ),
    ).rejects.toMatchObject({ cause: { code: '23503' } });
    expect(await app.withUserTx(b, (tx) => readSendApproval(tx, b))).toBeNull();
    expect(await app.withUserTx(b, (tx) => ownedProfileIds(tx, b, [pa1, pb]))).toEqual(
      new Set([pb]),
    );
  });

  it('keeps the approval id when narrowing, and drops a deleted profile from the scope', async () => {
    const before = await app.withUserTx(a, (tx) => readSendApproval(tx, a));
    expect(await app.withUserTx(a, (tx) => writeNarrow(tx, a, scope({ dailyLimit: 3 }), at))).toBe(
      true,
    );
    const after = await app.withUserTx(a, (tx) => readSendApproval(tx, a));
    expect(after?.approvalId).toBe(before?.approvalId);
    expect(after?.scope).toMatchObject({ dailyLimit: 3, profileIds: [pa1] });
    await app.withUserTx(a, (tx) =>
      writeGrant(tx, a, grant(randomUUID(), scope({ profileIds: [pa1, pa2] }))),
    );
    await tdb.pool.query('DELETE FROM profiles WHERE id = $1', [pa2]);
    expect((await app.withUserTx(a, (tx) => readSendApproval(tx, a)))?.scope.profileIds).toEqual([
      pa1,
    ]);
  });

  it('guards reactivation: a withdrawn row needs a new approval id to become active', async () => {
    const current = await app.withUserTx(a, (tx) => readSendApproval(tx, a));
    expect(await app.withUserTx(a, (tx) => writeWithdraw(tx, a, at))).toBe(true);
    expect(await app.withUserTx(a, (tx) => writeWithdraw(tx, a, at))).toBe(false);
    expect(await app.withUserTx(a, (tx) => readSendApproval(tx, a))).toMatchObject({
      status: 'withdrawn',
      withdrawnAt: at,
    });
    // The same id again: refused by the trigger (check_violation).
    await expect(
      app.withUserTx(a, (tx) => writeGrant(tx, a, grant(current?.approvalId ?? '', scope()))),
    ).rejects.toMatchObject({ cause: { code: '23514' } });
    // A new id: accepted, active again, and not withdrawn.
    await app.withUserTx(a, (tx) => writeGrant(tx, a, grant(randomUUID(), scope())));
    expect(await app.withUserTx(a, (tx) => readSendApproval(tx, a))).toMatchObject({
      status: 'active',
      withdrawnAt: null,
    });
  });

  it('refuses out-of-range values and unknown answer groups in the database', async () => {
    const client = await tdb.pool.connect();
    try {
      await client.query('BEGIN');
      for (const set of [
        'daily_limit = 21',
        'daily_limit = 0',
        'min_fit = 101',
        "answer_groups = ARRAY['contact','everything']",
        "granted_client = 'cli'",
        "status = 'withdrawn'",
        'text_version = 0',
      ]) {
        expect(
          await sqlState(client, `UPDATE send_approvals SET ${set} WHERE user_id = $1`, [a]),
          set,
        ).toBe('23514');
      }
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('has no delete grant for the app or the worker, and the worker cannot rewrite the row', async () => {
    for (const kind of ['app', 'worker'] as const) {
      const login = new pg.Client({ connectionString: await tdb.loginUrl(kind) });
      await login.connect();
      try {
        await login.query('BEGIN');
        await login.query('SELECT set_config($1, $2, true)', ['app.user_id', a]);
        const probe = (text: string) => sqlState(login as unknown as pg.PoolClient, text);
        expect(await probe('DELETE FROM send_approvals'), kind).toBe('42501');
        if (kind === 'worker') {
          expect(await probe("UPDATE send_approvals SET status = 'withdrawn'")).toBe('42501');
          expect(
            await probe(
              'INSERT INTO send_approval_profiles (user_id, profile_id) VALUES (null, null)',
            ),
          ).toBe('42501');
        }
      } finally {
        await login.query('ROLLBACK').catch(() => undefined);
        await login.end();
      }
    }
  });

  it('lets the worker lock the row, and a withdrawal waits for the holder of the lock (condition 1)', async () => {
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const order: string[] = [];
    const holder = worker.withUserTx(a, async (tx) => {
      expect((await lockSendApproval(tx, a))?.status).toBe('active');
      locked();
      await hold;
      order.push('holder done');
    });
    await isLocked;
    const withdrawal = app
      .withUserTx(a, (tx) => writeWithdraw(tx, a, at))
      .then((ok) => {
        order.push('withdrawn');
        return ok;
      });
    await new Promise((r) => setTimeout(r, 300));
    expect(order).toEqual([]);
    release();
    await holder;
    expect(await withdrawal).toBe(true);
    expect(order).toEqual(['holder done', 'withdrawn']);
  });

  it('checks that company ids exist, so an unknown one can be refused', async () => {
    const unknown = randomUUID();
    expect(await app.withUserTx(a, (tx) => existingCompanyIds(tx, [company, unknown]))).toEqual(
      new Set([company]),
    );
  });
});
