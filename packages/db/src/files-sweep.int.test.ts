/**
 * Upload scan sweep storage (T-716 sections 5, 6 and 11): the scope sees only pending rows, abandons
 * after 24 h (not before), lists stalled scans under the attempts cap, and never reaches a clean or
 * quarantined row.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  bumpScanAttempts,
  finishAbandonedUploads,
  listAbandonedUploads,
  listStalledScans,
  requeueStalledScans,
} from './files-sweep.js';
import { type DataAccess } from './index.js';
import {
  asRole,
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from './__tests__/db.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
describe.skipIf(DATABASE_URL === undefined)('T-716 files sweep storage', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const user = randomUUID();
  const sweep = { scope: 'files_sweep' as const, reason: 'test', trace: testTraceOrigin() };

  const file = async (opts: {
    age: string;
    scan: string | null;
    requested?: string;
    attempts?: number;
  }) =>
    (
      await tdb.pool.query<{ id: string }>(
        `INSERT INTO files (user_id, purpose, object_key, sha256, scan_status, created_at,
                            scan_requested_at, scan_attempts)
         VALUES ($1, 'resume', $2, 'x', $3, now() - $4::interval,
                 CASE WHEN $5::text IS NULL THEN NULL ELSE now() - $5::interval END, $6)
         RETURNING id`,
        [
          user,
          `users/${user}/resume/${randomUUID()}`,
          opts.scan,
          opts.age,
          opts.requested ?? null,
          opts.attempts ?? 0,
        ],
      )
    ).rows[0]?.id ?? '';

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      'wos_fs',
      'fs@example.test',
    ]);
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('abandoned uploads: pending rows past 24 h only (23 h 59 min stays, 24 h 1 min goes)', async () => {
    const young = await file({ age: '23 hours 59 minutes', scan: 'pending' });
    const old = await file({ age: '24 hours 1 minute', scan: 'pending' });
    const oldClean = await file({ age: '300 hours', scan: 'clean' });
    const oldQuarantined = await file({ age: '300 hours', scan: 'quarantined' });
    const due = await data.withSystemTx(sweep, (tx) => listAbandonedUploads(tx, 100));
    const ids = due.map((d) => d.fileId);
    expect(ids).toContain(old);
    expect(ids).not.toContain(young);
    expect(ids).not.toContain(oldClean);
    expect(ids).not.toContain(oldQuarantined);
    expect(due.find((d) => d.fileId === old)).toMatchObject({ userId: user });

    // A row promoted between listing and the finish survives; a young row is never deleted.
    await tdb.pool.query("UPDATE files SET scan_status = 'clean' WHERE id = $1", [old]);
    const n = await data.withSystemTx(sweep, (tx) =>
      finishAbandonedUploads(tx, [old, young, oldClean, oldQuarantined]),
    );
    expect(n).toBe(0);
    expect(
      (
        await tdb.pool.query('SELECT 1 FROM files WHERE id = ANY($1)', [
          [old, young, oldClean, oldQuarantined],
        ])
      ).rowCount,
    ).toBe(4);
    await tdb.pool.query("UPDATE files SET scan_status = 'pending' WHERE id = $1", [old]);
    expect(await data.withSystemTx(sweep, (tx) => finishAbandonedUploads(tx, [old]))).toBe(1);
    expect(await data.withSystemTx(sweep, (tx) => finishAbandonedUploads(tx, []))).toBe(0);
  });

  it('stalled scans: requested over 1 h ago, still pending, under 5 attempts; bump counts one', async () => {
    const stalled = await file({ age: '2 hours', scan: 'pending', requested: '90 minutes' });
    const recent = await file({ age: '2 hours', scan: 'pending', requested: '10 minutes' });
    const capped = await file({
      age: '2 hours',
      scan: 'pending',
      requested: '90 minutes',
      attempts: 5,
    });
    const notRequested = await file({ age: '2 hours', scan: 'pending' });
    const done = await file({ age: '2 hours', scan: 'clean', requested: '90 minutes' });
    const found = await data.withSystemTx(sweep, (tx) => listStalledScans(tx, 100));
    const ids = found.map((f) => f.fileId);
    expect(ids).toContain(stalled);
    for (const other of [recent, capped, notRequested, done]) expect(ids).not.toContain(other);

    expect(
      await data.withSystemTx(sweep, (tx) =>
        bumpScanAttempts(tx, [stalled, recent, capped, notRequested, done]),
      ),
    ).toBe(1);
    const attempts = await tdb.pool.query<{ id: string; scan_attempts: number }>(
      'SELECT id, scan_attempts FROM files WHERE id = ANY($1)',
      [[stalled, recent, capped, notRequested, done]],
    );
    const by = Object.fromEntries(attempts.rows.map((r) => [r.id, r.scan_attempts]));
    expect(by).toEqual({
      [stalled]: 1,
      [recent]: 0,
      [capped]: 5,
      [notRequested]: 0,
      [done]: 0,
    });
  });

  it('re-queues a stalled scan once per attempt number, ids only, and not clean, capped or recent rows', async () => {
    await tdb.pool.query('DELETE FROM files');
    const stalled = await file({
      age: '3 hours',
      scan: 'pending',
      requested: '2 hours',
      attempts: 2,
    });
    const recent = await file({ age: '3 hours', scan: 'pending', requested: '10 minutes' });
    const capped = await file({
      age: '3 hours',
      scan: 'pending',
      requested: '2 hours',
      attempts: 5,
    });
    const done = await file({ age: '3 hours', scan: 'clean', requested: '2 hours' });
    const queued = async () =>
      (
        await tdb.pool.query<{ idempotency_key: string; payload: unknown; user_id: string }>(
          `SELECT idempotency_key, payload, user_id FROM outbox
            WHERE topic = 'files.scan' AND payload->>'fileId' = ANY($1) ORDER BY idempotency_key`,
          [[stalled, recent, capped, done]],
        )
      ).rows;

    expect(await data.withSystemTx(sweep, (tx) => requeueStalledScans(tx, 100))).toBe(1);
    expect(await queued()).toEqual([
      {
        idempotency_key: `files.scan:${stalled}:2`,
        payload: { fileId: stalled, userId: user },
        user_id: user,
      },
    ]);
    // The request time moved forward, so the next hourly run leaves it alone until it stalls again.
    expect(await data.withSystemTx(sweep, (tx) => requeueStalledScans(tx, 100))).toBe(0);
    expect((await queued()).length).toBe(1);
    // After another worker run the attempt count moved on and a new key is queued.
    await tdb.pool.query(
      "UPDATE files SET scan_attempts = 3, scan_requested_at = now() - interval '2 hours' WHERE id = $1",
      [stalled],
    );
    expect(await data.withSystemTx(sweep, (tx) => requeueStalledScans(tx, 100))).toBe(1);
    expect((await queued()).map((r) => r.idempotency_key)).toEqual([
      `files.scan:${stalled}:2`,
      `files.scan:${stalled}:3`,
    ]);
  });

  it('re-queue needs the scope and opens no other outbox write', async () => {
    const other = { scope: 'retention_purge' as const, reason: 't', trace: testTraceOrigin() };
    await expect(data.withSystemTx(other, (tx) => requeueStalledScans(tx, 10))).rejects.toThrow();
    await expect(
      data.withSystemTx(sweep, (tx) =>
        tx.execute(
          sql`INSERT INTO outbox (user_id, topic, payload, idempotency_key, status)
              VALUES (${user}, 'files.scan', '{}'::jsonb, 'x', 'pending')`,
        ),
      ),
    ).rejects.toThrow();
  });

  it('the worker reaches nothing but the functions: no direct rows, scope required', async () => {
    await file({ age: '30 hours', scan: 'pending' });
    const direct = await data.withSystemTx(sweep, (tx) =>
      tx.execute(sql`SELECT count(*)::int AS f FROM files`),
    );
    expect(direct.rows[0]).toMatchObject({ f: 0 });
    const other = { scope: 'retention_purge' as const, reason: 't', trace: testTraceOrigin() };
    await expect(data.withSystemTx(other, (tx) => listAbandonedUploads(tx, 10))).rejects.toThrow();
    await expect(data.withSystemTx(other, (tx) => listStalledScans(tx, 10))).rejects.toThrow();
    await expect(
      data.withSystemTx(other, (tx) => finishAbandonedUploads(tx, [randomUUID()])),
    ).rejects.toThrow();
    await expect(
      data.withSystemTx(other, (tx) => bumpScanAttempts(tx, [randomUUID()])),
    ).rejects.toThrow();
  });

  it('a forged scope or gate set by the app role opens nothing, and the gate is closed after a call', async () => {
    const stranger = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      stranger,
      'wos_fs_other',
      'fs2@example.test',
    ]);
    const old = await file({ age: '30 hours', scan: 'pending' });
    await asRole(tdb.pool, 'autopilot_app', stranger, async (c) => {
      await c.query("SELECT set_config('app.system_scope', 'files_sweep', true)");
      await c.query("SELECT set_config('app.files_sweep', 'on', true)");
      expect((await c.query('SELECT 1 FROM files WHERE id = $1', [old])).rowCount).toBe(0);
      expect((await c.query('DELETE FROM files WHERE id = $1', [old])).rowCount).toBe(0);
      await expect(c.query('SELECT * FROM app_files_sweep_due(10)')).rejects.toThrow(
        /permission denied/,
      );
    });
    const gate = await data.withSystemTx(sweep, async (tx) => {
      await listAbandonedUploads(tx, 10);
      return (
        await tx.execute<{ g: string }>(sql`SELECT current_setting('app.files_sweep', true) AS g`)
      ).rows[0]?.g;
    });
    expect(gate).toBe('');
    expect((await tdb.pool.query('SELECT 1 FROM files WHERE id = $1', [old])).rowCount).toBe(1);
  });
});
