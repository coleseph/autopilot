/**
 * T-210 retention purge on real Postgres. Rows are seeded on both sides of each cutoff with the
 * superuser pool; the job runs as autopilot_worker under `retention_purge`.
 */
import { PURGE_SKIPPED, RETENTION_RULES, purgeSpecs, purgeStatement } from '@autopilot/core';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runRetentionPurge } from './purge.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
describe.skipIf(DATABASE_URL === undefined)('retention purge (T-210)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const userId = randomUUID();

  const idOf = (res: { rows: unknown[] }): string => (res.rows[0] as { id: string }).id;
  const ids = async (table: string): Promise<string[]> =>
    (await tdb.pool.query<{ id: string }>(`SELECT id FROM "${table}" ORDER BY id`)).rows.map(
      (r) => r.id,
    );
  const count = async (table: string, where = 'true'): Promise<number> =>
    Number(
      (await tdb.pool.query<{ n: string }>(`SELECT count(*) AS n FROM "${table}" WHERE ${where}`))
        .rows[0]?.n,
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
      userId,
      `wos_${userId}`,
      `${userId}@example.test`,
    ]);
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('plans one statement per scheduled table and every statement runs as the worker', async () => {
    const specs = purgeSpecs(RETENTION_RULES);
    expect(specs.length).toBeGreaterThanOrEqual(20);
    const summary = await runRetentionPurge(data);
    expect(summary.purged.map((p) => p.table)).toEqual(specs.map((s) => s.table));
    expect(summary.purged.every((p) => p.deleted === 0 && !p.more)).toBe(true);
    expect(summary.skipped.map((s) => s.table).sort()).toEqual(Object.keys(PURGE_SKIPPED).sort());
    expect(purgeStatement(specs[0] as (typeof specs)[number])).toContain('LIMIT $1');
  });

  it('deletes age rows past the cutoff and keeps the rest (notifications, 90 days)', async () => {
    const ins = (age: string) =>
      tdb.pool.query(
        `INSERT INTO notifications (user_id, channel, kind, created_at) VALUES ($1,'email','x', now() - interval '${age}') RETURNING id`,
        [userId],
      );
    const old = idOf(await ins('91 days'));
    const fresh = idOf(await ins('89 days'));
    const summary = await runRetentionPurge(data);
    expect(summary.purged.find((p) => p.table === 'notifications')?.deleted).toBe(1);
    const left = await ids('notifications');
    expect(left).toContain(fresh);
    expect(left).not.toContain(old);
  });

  it('T-847 AC 5: an invitation row goes after 18 months, like the email it came from; the item stays', async () => {
    const item = idOf(
      await tdb.pool.query(
        "INSERT INTO interview_items (user_id, status) VALUES ($1, 'scheduled') RETURNING id",
        [userId],
      ),
    );
    const ins = (uid: string, age: string) =>
      tdb.pool.query(
        `INSERT INTO interview_invitations (user_id, interview_item_id, ical_uid, created_at) VALUES ($1,$2,$3, now() - interval '${age}') RETURNING id`,
        [userId, item, uid],
      );
    const old = idOf(await ins('old@cal.example', '19 months'));
    const fresh = idOf(await ins('fresh@cal.example', '17 months'));
    const summary = await runRetentionPurge(data);
    expect(summary.purged.find((p) => p.table === 'interview_invitations')?.deleted).toBe(1);
    const left = await ids('interview_invitations');
    expect(left).toContain(fresh);
    expect(left).not.toContain(old);
    expect(await ids('interview_items')).toContain(item);
  });

  it('honours the status filter (outbox: delivered rows after 7 days only)', async () => {
    const ins = (status: string, age: string) =>
      tdb.pool.query(
        `INSERT INTO outbox (user_id, topic, status, updated_at) VALUES ($1,'t',$2, now() - interval '${age}') RETURNING id`,
        [userId, status],
      );
    // updated_at is maintained by trigger on UPDATE only, so the backdated insert sticks.
    const oldDelivered = idOf(await ins('delivered', '8 days'));
    const oldPending = idOf(await ins('pending', '8 days'));
    const freshDelivered = idOf(await ins('delivered', '6 days'));
    await runRetentionPurge(data);
    const left = await ids('outbox');
    expect(left).toContain(oldPending);
    expect(left).toContain(freshDelivered);
    expect(left).not.toContain(oldDelivered);
  });

  it('uses the earliest of revoked_at and expires_at (extension_pairings, 90 days)', async () => {
    let n = 10;
    const ins = (expires: string, revoked: string | null) =>
      tdb.pool.query(
        `INSERT INTO extension_pairings (user_id, token_hash, audience, expires_at, revoked_at)
         VALUES ($1, decode('${String(n++)}','hex'), 'ext', now() - interval '${expires}', ${revoked === null ? 'NULL' : `now() - interval '${revoked}'`}) RETURNING id`,
        [userId],
      );
    const expiredLongAgo = idOf(await ins('100 days', null));
    const revokedLongAgo = idOf(await ins('1 day', '100 days'));
    const recent = idOf(await ins('10 days', null));
    const live = idOf(
      await tdb.pool.query(
        `INSERT INTO extension_pairings (user_id, token_hash, audience, expires_at)
         VALUES ($1, decode('01','hex'), 'ext', now() + interval '30 days') RETURNING id`,
        [userId],
      ),
    );
    await runRetentionPurge(data);
    const left = await ids('extension_pairings');
    expect(left).toEqual(expect.arrayContaining([recent, live]));
    expect(left).not.toContain(expiredLongAgo);
    expect(left).not.toContain(revokedLongAgo);
  });

  it('purges audit_events past 3 years under the scope, and no other scope can', async () => {
    await tdb.pool.query(
      `INSERT INTO audit_events (user_id, actor, action, created_at) VALUES
       (NULL, 'system:test', 'old.row', now() - interval '3 years 1 day'),
       (NULL, 'system:test', 'new.row', now() - interval '2 years')`,
    );
    // Another scope sees no due rows (policy) and the trigger would reject the delete anyway.
    await data.withSystemTx(
      { scope: 'discovery', reason: 'attempt', trace: testTraceOrigin() },
      (tx) => tx.execute(sql`DELETE FROM audit_events WHERE action = 'old.row'`),
    );
    await expect(
      tdb.pool.query(`DELETE FROM audit_events WHERE action = 'new.row'`),
    ).rejects.toThrow(/append-only/);
    expect(await count('audit_events', `action = 'old.row'`)).toBe(1);
    await runRetentionPurge(data);
    expect(await count('audit_events', `action = 'old.row'`)).toBe(0);
    expect(await count('audit_events', `action = 'new.row'`)).toBe(1);
    const proof = await tdb.pool.query<{ target_id: string; user_id: string | null }>(
      `SELECT target_id, user_id FROM audit_events WHERE action = 'data.delete' AND target_id LIKE 'audit_events:%'`,
    );
    expect(proof.rows).toEqual([{ target_id: 'audit_events:1', user_id: null }]);
  });

  it('writes one data.delete audit row per purged table with the count', async () => {
    const rows = await tdb.pool.query<{ target_id: string }>(
      `SELECT target_id FROM audit_events WHERE action = 'data.delete' ORDER BY target_id`,
    );
    const ids = rows.rows.map((r) => r.target_id);
    expect(ids).toEqual(
      expect.arrayContaining(['notifications:1', 'outbox:1', 'extension_pairings:2']),
    );
  });

  it('does not touch append-only tables other than audit_events (consents)', async () => {
    await tdb.pool.query(
      `INSERT INTO consents (user_id, purpose, policy_version, granted, created_at) VALUES ($1,'tos','1', true, now() - interval '10 years')`,
      [userId],
    );
    await runRetentionPurge(data);
    expect(await count('consents')).toBe(1);
  });

  it('batches: a table with more due rows than the batch size drains across batches', async () => {
    await tdb.pool.query(
      `INSERT INTO notifications (user_id, channel, kind, created_at)
       SELECT $1,'email','bulk', now() - interval '200 days' FROM generate_series(1, 25)`,
      [userId],
    );
    const summary = await runRetentionPurge(data, { batchSize: 10 });
    expect(summary.purged.find((p) => p.table === 'notifications')).toMatchObject({
      deleted: 25,
      more: false,
    });
    const capped = await (async () => {
      await tdb.pool.query(
        `INSERT INTO notifications (user_id, channel, kind, created_at)
         SELECT $1,'email','bulk', now() - interval '200 days' FROM generate_series(1, 25)`,
        [userId],
      );
      return runRetentionPurge(data, { batchSize: 10, maxBatches: 2 });
    })();
    expect(capped.purged.find((p) => p.table === 'notifications')).toMatchObject({
      deleted: 20,
      more: true,
    });
  });
});
