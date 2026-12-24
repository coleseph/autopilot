/**
 * T-716 abandoned upload sweep (AC 4) with a controlled age: a pending file at 23 h 59 min stays,
 * one at 24 h 1 min goes with its object, clean and quarantined files are never touched, a failed
 * object delete keeps the row for the next run, and the run is audited with counts only.
 */
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { createS3QuarantineStore, type QuarantineStore } from './quarantine-store.js';
import { runFilesSweep } from './sweep.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
describe.skipIf(DATABASE_URL === undefined)('T-716 runFilesSweep', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const user = randomUUID();
  const deletedKeys: string[] = [];
  const failing = new Set<string>();
  const store: QuarantineStore = {
    deleteAllVersions: (key) => {
      if (failing.has(key)) return Promise.reject(new Error('s3 down'));
      deletedKeys.push(key);
      return Promise.resolve();
    },
  };

  const file = async (age: string, scan: string) => {
    const key = `users/${user}/resume/${randomUUID()}`;
    const id = (
      await tdb.pool.query<{ id: string }>(
        `INSERT INTO files (user_id, purpose, object_key, sha256, scan_status, created_at)
         VALUES ($1, 'resume', $2, 'x', $3, now() - $4::interval) RETURNING id`,
        [user, key, scan, age],
      )
    ).rows[0]?.id;
    return { id: id ?? '', key };
  };
  const exists = async (id: string) =>
    ((await tdb.pool.query('SELECT 1 FROM files WHERE id = $1', [id])).rowCount ?? 0) > 0;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      'wos_fsw',
      'fsw@example.test',
    ]);
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('keeps 23 h 59 min, removes 24 h 1 min with its object, never touches clean or quarantined', async () => {
    const young = await file('23 hours 59 minutes', 'pending');
    const old = await file('24 hours 1 minute', 'pending');
    const clean = await file('900 hours', 'clean');
    const quarantined = await file('900 hours', 'quarantined');
    const out = await runFilesSweep({ data, store });
    expect(out).toMatchObject({ deleted: 1, failed: 0, more: false });
    expect(await exists(old.id)).toBe(false);
    expect(deletedKeys).toEqual([old.key]);
    for (const f of [young, clean, quarantined]) expect(await exists(f.id)).toBe(true);
    const audit = await tdb.pool.query<{ target_id: string }>(
      "SELECT target_id FROM audit_events WHERE action = 'data.delete' AND actor = 'system:files_sweep'",
    );
    expect(audit.rows).toEqual([{ target_id: 'files.abandoned:1' }]);
    expect(await runFilesSweep({ data, store })).toMatchObject({ deleted: 0 });
  });

  it('keeps the row when the object delete fails, and retries next run', async () => {
    const f = await file('30 hours', 'pending');
    failing.add(f.key);
    expect(await runFilesSweep({ data, store })).toMatchObject({ deleted: 0, failed: 1 });
    expect(await exists(f.id)).toBe(true);
    failing.clear();
    expect(await runFilesSweep({ data, store })).toMatchObject({ deleted: 1, failed: 0 });
    expect(await exists(f.id)).toBe(false);
  });

  it('queues a stalled scan again once per attempt, and leaves fresh, capped and clean ones', async () => {
    const stalled = await file('3 hours', 'pending');
    const fresh = await file('3 hours', 'pending');
    const capped = await file('3 hours', 'pending');
    const clean = await file('3 hours', 'clean');
    await tdb.pool.query(
      `UPDATE files SET scan_requested_at = now() - CASE WHEN id = $1 THEN interval '10 minutes'
                                                         ELSE interval '2 hours' END,
                        scan_attempts = CASE WHEN id = $2 THEN 5 ELSE 1 END
        WHERE id = ANY($3)`,
      [fresh.id, capped.id, [stalled.id, fresh.id, capped.id, clean.id]],
    );
    const queued = async () =>
      (
        await tdb.pool.query<{ idempotency_key: string }>(
          "SELECT idempotency_key FROM outbox WHERE topic = 'files.scan' AND payload->>'fileId' = ANY($1)",
          [[stalled.id, fresh.id, capped.id, clean.id]],
        )
      ).rows.map((r) => r.idempotency_key);
    expect(await runFilesSweep({ data, store })).toMatchObject({ deleted: 0, requeued: 1 });
    expect(await queued()).toEqual([`files.scan:${stalled.id}:1`]);
    expect(await runFilesSweep({ data, store })).toMatchObject({ requeued: 0 });
    expect(await queued()).toHaveLength(1);
  });

  it('stops at the batch cap and says there is more', async () => {
    for (let i = 0; i < 3; i += 1) await file('30 hours', 'pending');
    const out = await runFilesSweep({ data, store, batchSize: 1, maxBatches: 2 });
    expect(out).toMatchObject({ deleted: 2, more: true });
    expect(await runFilesSweep({ data, store })).toMatchObject({ deleted: 1, more: false });
  });
});

describe('createS3QuarantineStore', () => {
  const ID = '0190f000-0000-7000-8000-0000000000a1';
  const key = `users/${ID}/resume/${ID}`;
  type Call = { name: string; input: Record<string, unknown> };
  const fake = (versions: { Key: string; VersionId: string }[]) => {
    const calls: Call[] = [];
    return {
      calls,
      client: {
        send: (cmd: { constructor: { name: string }; input: Record<string, unknown> }) => {
          calls.push({ name: cmd.constructor.name, input: cmd.input });
          return Promise.resolve(
            cmd.constructor.name === 'ListObjectVersionsCommand'
              ? { Versions: versions, IsTruncated: false }
              : {},
          );
        },
      },
    };
  };

  it('deletes every version of the key and no other object', async () => {
    const f = fake([
      { Key: key, VersionId: 'v1' },
      { Key: key, VersionId: 'v2' },
      { Key: `${key}-other`, VersionId: 'v9' },
    ]);
    await createS3QuarantineStore({ client: f.client, quarantineBucket: 'q' }).deleteAllVersions(
      key,
    );
    const deletes = f.calls.filter((c) => c.name === 'DeleteObjectCommand');
    expect(deletes.map((c) => c.input['VersionId'])).toEqual(['v1', 'v2']);
    expect(deletes.every((c) => c.input['Bucket'] === 'q' && c.input['Key'] === key)).toBe(true);
  });

  it('refuses a key that is not an upload key', async () => {
    const f = fake([]);
    const store = createS3QuarantineStore({ client: f.client, quarantineBucket: 'q' });
    for (const bad of ['users/x/resume/y', `users/${ID}/export/${ID}`, `../${key}`, 'stt/a.json'])
      await expect(store.deleteAllVersions(bad)).rejects.toThrow(/may only delete/);
    expect(f.calls).toEqual([]);
  });
});
