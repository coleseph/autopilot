/** T-210 deletion request, cancel and status on real Postgres (design 3.1). */
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { createPrivacyService, GRACE_DAYS } from './service';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
describe.skipIf(DATABASE_URL === undefined)('privacy service (T-210)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const a = randomUUID();
  const b = randomUUID();
  const revoked: string[] = [];
  const t0 = new Date('2026-12-19T12:00:00.000Z');
  const svc = () =>
    createPrivacyService({
      data,
      now: () => t0,
      revokeSessions: ({ userId: id }) => {
        revoked.push(id);
        return Promise.resolve();
      },
    });
  const q = (text: string, params: unknown[] = []) => tdb.pool.query(text, params);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'privacy', { max: 4 });
    for (const id of [a, b]) {
      await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
        id,
        `wos_${id}`,
        `${id}@example.test`,
      ]);
      await q(
        `INSERT INTO profiles (user_id, name, is_default, autonomy) VALUES ($1,'main', true, 'auto')`,
        [id],
      );
      await q(
        `INSERT INTO extension_pairings (user_id, token_hash, audience, expires_at)
         VALUES ($1, decode(md5($2),'hex'), 'ext', now() + interval '30 days')`,
        [id, id],
      );
    }
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('starts the grace period with the immediate effects, for that user only', async () => {
    expect(await svc().deletionStatus(a)).toEqual({
      status: 'none',
      requestedAt: null,
      scheduledFor: null,
    });
    const status = await svc().requestDeletion(a);
    expect(status).toEqual({
      status: 'scheduled',
      requestedAt: t0.toISOString(),
      scheduledFor: new Date(t0.getTime() + GRACE_DAYS * 86_400_000).toISOString(),
    });
    expect((await q('SELECT status FROM users WHERE id = $1', [a])).rows).toEqual([
      { status: 'pending_deletion' },
    ]);
    expect((await q('SELECT autonomy FROM profiles WHERE user_id = $1', [a])).rows).toEqual([
      { autonomy: 'manual' },
    ]);
    expect(
      (
        await q('SELECT revoked_at IS NOT NULL AS r FROM extension_pairings WHERE user_id = $1', [
          a,
        ])
      ).rows,
    ).toEqual([{ r: true }]);
    expect(
      (
        await q(
          `SELECT 1 FROM audit_events WHERE user_id = $1 AND action = 'account.delete.request'`,
          [a],
        )
      ).rowCount,
    ).toBe(1);
    expect(revoked).toEqual([a]);
    // The other user is untouched.
    expect((await q('SELECT status FROM users WHERE id = $1', [b])).rows).toEqual([
      { status: 'active' },
    ]);
    expect((await q('SELECT autonomy FROM profiles WHERE user_id = $1', [b])).rows).toEqual([
      { autonomy: 'auto' },
    ]);
  });

  it('is idempotent while a request is active', async () => {
    const again = await svc().requestDeletion(a);
    expect(again.status).toBe('scheduled');
    expect((await q('SELECT 1 FROM deletion_requests WHERE user_id = $1', [a])).rowCount).toBe(1);
  });

  it('cancels a scheduled request, restores the account, and keeps Auto off', async () => {
    const cancelled = await svc().cancelDeletion(a);
    expect(cancelled).toMatchObject({ status: 'cancelled', scheduledFor: null });
    expect((await q('SELECT status FROM users WHERE id = $1', [a])).rows).toEqual([
      { status: 'active' },
    ]);
    expect((await q('SELECT autonomy FROM profiles WHERE user_id = $1', [a])).rows).toEqual([
      { autonomy: 'manual' },
    ]);
    await expect(svc().cancelDeletion(a)).rejects.toMatchObject({ code: 'conflict' });
  });

  it('allows a fresh request after a cancel and cannot cancel a running one', async () => {
    expect((await svc().requestDeletion(a)).status).toBe('scheduled');
    expect((await q('SELECT 1 FROM deletion_requests WHERE user_id = $1', [a])).rowCount).toBe(2);
    await q(
      `UPDATE deletion_requests SET status = 'running' WHERE user_id = $1 AND status = 'scheduled'`,
      [a],
    );
    await expect(svc().cancelDeletion(a)).rejects.toMatchObject({ code: 'conflict' });
    expect((await svc().deletionStatus(a)).status).toBe('running');
  });
});
