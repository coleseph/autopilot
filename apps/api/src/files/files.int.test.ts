/**
 * T-716 `complete` against the real database: the scan request and its outbox row commit together,
 * once per file, and a file that already left `pending` queues nothing.
 */
import { originIt } from '@autopilot/observability/testing';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { createDrizzleFilesRepo } from './drizzle-repo.js';
import { createMemoryObjectStore } from './memory-store.js';
import { createFilesService } from './service.js';

const it = originIt(vitestIt);

describe.skipIf(DATABASE_URL === undefined)('T-716 files.complete (database)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const user = randomUUID();
  const store = createMemoryObjectStore('test');
  const outbox = async (fileId: string) =>
    (
      await tdb.pool.query<{ payload: Record<string, unknown>; user_id: string }>(
        "SELECT payload, user_id FROM outbox WHERE topic = 'files.scan' AND payload->>'fileId' = $1",
        [fileId],
      )
    ).rows;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app', { max: 4 });
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      'wos_fcomplete',
      'fcomplete@example.test',
    ]);
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  async function upload(svc: ReturnType<typeof createFilesService>, size = 20) {
    const r = await svc.requestUpload(user, {
      purpose: 'resume',
      filename: 'cv.pdf',
      contentType: 'application/pdf',
      sizeBytes: size,
    });
    const key =
      (
        await tdb.pool.query<{ object_key: string }>('SELECT object_key FROM files WHERE id = $1', [
          r.fileId,
        ])
      ).rows[0]?.object_key ?? '';
    await store.put('quarantine', key, new Uint8Array(size));
    return { fileId: r.fileId, key };
  }

  it('rejects an oversize upload and leaves the object to the lifecycle: the API cannot delete from quarantine', async () => {
    const repo = createDrizzleFilesRepo(data);
    const svc = createFilesService({ repo, store });
    const f = await upload(svc, 20);
    await store.put('quarantine', f.key, new Uint8Array(5 * 1024 * 1024));
    await expect(svc.complete(user, f.fileId)).rejects.toMatchObject({ code: 'invalid_request' });
    expect(await store.head('quarantine', f.key)).not.toBeNull();
    const left = await tdb.pool.query('SELECT 1 FROM files WHERE id = $1', [f.fileId]);
    expect(left.rows).toHaveLength(0);
  });

  it('pins the version and queues exactly one files.scan row with ids only', async () => {
    const repo = createDrizzleFilesRepo(data);
    const svc = createFilesService({ repo, store });
    const f = await upload(svc);
    expect(await svc.complete(user, f.fileId)).toBe('pending');
    expect(await svc.complete(user, f.fileId)).toBe('pending'); // a repeat queues nothing
    const row = (
      await tdb.pool.query<{ scan_version_id: string; scan_requested_at: Date | null }>(
        'SELECT scan_version_id, scan_requested_at FROM files WHERE id = $1',
        [f.fileId],
      )
    ).rows[0];
    expect(row?.scan_version_id).toBe('v1');
    expect(row?.scan_requested_at).not.toBeNull();
    const queued = await outbox(f.fileId);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ user_id: user });
    expect(queued[0]?.payload).toMatchObject({ fileId: f.fileId, userId: user });
    expect(Object.keys(queued[0]?.payload ?? {}).sort()).toEqual(
      ['fileId', 'trace', 'userId'].filter((k) => k in (queued[0]?.payload ?? {})).sort(),
    );
  });

  it('queues nothing for a file that is no longer pending', async () => {
    const repo = createDrizzleFilesRepo(data);
    const svc = createFilesService({ repo, store });
    const f = await upload(svc);
    await tdb.pool.query("UPDATE files SET scan_status = 'clean' WHERE id = $1", [f.fileId]);
    expect(await svc.complete(user, f.fileId)).toBe('clean');
    expect(await outbox(f.fileId)).toHaveLength(0);
    expect(await repo.requestScan(user, f.fileId, 'v1')).toBe(false);
  });

  it("does not let another user's id request a scan", async () => {
    const repo = createDrizzleFilesRepo(data);
    const svc = createFilesService({ repo, store });
    const f = await upload(svc);
    expect(await repo.requestScan(randomUUID(), f.fileId, 'v1')).toBe(false);
    expect(await outbox(f.fileId)).toHaveLength(0);
  });
});
