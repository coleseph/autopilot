/** T-210 part 6: export request, status and download on real Postgres (design 2.1). */
import { originIt } from '@autopilot/observability/testing';
import { exportArchiveRef, exportObjectKey } from '@autopilot/core';
import { UserKey } from '@autopilot/crypto';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import type { Bucket, ObjectStore } from '../files/ports';
import { createPrivacyService, EXPORT_REQUEST_WINDOW_HOURS, exportOutboxKey } from './service';

const it = originIt(vitestIt);

describe.skipIf(DATABASE_URL === undefined)('privacy exports (T-210 part 6)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const a = randomUUID();
  const b = randomUUID();
  let clock = new Date('2026-12-19T12:00:00.000Z');
  const keyFor = (u: string) => new UserKey(u, 1, Buffer.alloc(32, u === a ? 1 : 2));
  const objects = new Map<string, Uint8Array>();
  const presigned: { bucket: Bucket; key: string; filename: string; ttlSeconds: number }[] = [];
  const store: ObjectStore = {
    presignPut: () => Promise.reject(new Error('unused')),
    presignGet: (bucket, key, o) => {
      presigned.push({ bucket, key, ...o });
      return Promise.resolve(`https://files.example.test/${key}`);
    },
    head: (bucket, key) => {
      const bytes = objects.get(`${bucket}/${key}`);
      return Promise.resolve(
        bytes === undefined ? null : { sizeBytes: bytes.length, versionId: 'v1' },
      );
    },
    get: (bucket, key) => Promise.resolve(objects.get(`${bucket}/${key}`) ?? null),
    put: (bucket, key, bytes) => {
      objects.set(`${bucket}/${key}`, bytes);
      return Promise.resolve();
    },
    delete: (bucket, key) => {
      objects.delete(`${bucket}/${key}`);
      return Promise.resolve();
    },
  };
  const svc = (withIo = true) =>
    createPrivacyService({
      data,
      now: () => clock,
      revokeSessions: () => Promise.resolve(),
      ...(withIo ? { exports: { keys: { get: (u) => Promise.resolve(keyFor(u)) }, store } } : {}),
    });
  const q = (text: string, params: unknown[] = []) => tdb.pool.query(text, params);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'privacy', { max: 4 });
    for (const id of [a, b])
      await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
        id,
        `wos_${id}`,
        `${id}@example.test`,
      ]);
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('queues one export, enqueues its workflow once and audits the request', async () => {
    expect(await svc().exportStatus(a)).toEqual({ export: null });
    const job = await svc().requestExport(a);
    expect(job).toMatchObject({
      status: 'queued',
      requestedAt: clock.toISOString(),
      expiresAt: null,
    });
    const outbox = await q(
      'SELECT topic, payload, idempotency_key FROM outbox WHERE user_id = $1',
      [a],
    );
    expect(outbox.rows).toEqual([
      {
        topic: 'workflow.export',
        payload: {
          exportId: job.exportId,
          userId: a,
          trace: {
            traceparent: expect.stringMatching(/^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/) as string,
          },
        },
        idempotency_key: exportOutboxKey(job.exportId),
      },
    ]);
    const audit = await q(
      `SELECT action, target_type, target_id FROM audit_events WHERE user_id = $1 AND action LIKE 'export.%'`,
      [a],
    );
    expect(audit.rows).toEqual([
      { action: 'export.request', target_type: 'export', target_id: job.exportId },
    ]);
    expect(await svc().exportStatus(a)).toEqual({ export: job });
    // b sees nothing of a's export.
    expect(await svc().exportStatus(b)).toEqual({ export: null });
  });

  it('refuses a second request while one is active, then once a day', async () => {
    await expect(svc().requestExport(a)).rejects.toMatchObject({ code: 'conflict' });
    await q(`UPDATE export_jobs SET status = 'failed' WHERE user_id = $1`, [a]);
    await expect(svc().requestExport(a)).rejects.toMatchObject({ code: 'rate_limited' });
    clock = new Date(clock.getTime() + EXPORT_REQUEST_WINDOW_HOURS * 3_600_000);
    await expect(svc().requestExport(a)).resolves.toMatchObject({ status: 'queued' });
  });

  it('checks ownership inside the user transaction', async () => {
    const { export: mine } = await svc().exportStatus(a);
    if (mine === null) throw new Error('expected an export');
    expect(await data.withUserTx(a, (tx) => svc().ownsExport(tx, a, mine.exportId))).toBe(true);
    expect(await data.withUserTx(b, (tx) => svc().ownsExport(tx, b, mine.exportId))).toBe(false);
  });

  it('refuses download until ready and after expiry, and without storage configured', async () => {
    const { export: mine } = await svc().exportStatus(a);
    if (mine === null) throw new Error('expected an export');
    await expect(svc().downloadExport(a, mine.exportId)).rejects.toMatchObject({
      code: 'conflict',
    });
    await expect(svc(false).downloadExport(a, mine.exportId)).rejects.toMatchObject({
      code: 'internal',
    });
    await expect(svc().downloadExport(b, mine.exportId)).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(svc().downloadExport(a, randomUUID())).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('opens the sealed archive into a short-lived download and audits it', async () => {
    const { export: mine } = await svc().exportStatus(a);
    if (mine === null) throw new Error('expected an export');
    const id = mine.exportId;
    const plain = new TextEncoder().encode('PK-archive-bytes');
    objects.set(
      `clean/${exportObjectKey(a, id)}`,
      keyFor(a).encrypt(exportArchiveRef(a, id), plain),
    );
    const expiresAt = new Date(clock.getTime() + 7 * 86_400_000);
    await q(`UPDATE export_jobs SET status = 'ready', expires_at = $2 WHERE id = $1`, [
      id,
      expiresAt,
    ]);
    expect((await svc().exportStatus(a)).export).toMatchObject({
      status: 'ready',
      expiresAt: expiresAt.toISOString(),
    });

    const out = await svc().downloadExport(a, id);
    expect(out.expiresAt).toBe(new Date(clock.getTime() + 600_000).toISOString());
    const last = presigned.at(-1);
    expect(last).toMatchObject({ bucket: 'clean', ttlSeconds: 600 });
    expect(last?.filename).toMatch(/^autopilot-export-\d{4}-\d{2}-\d{2}\.zip$/);
    expect(last?.key.startsWith(`exports-tmp/`)).toBe(true);
    expect(last?.key).not.toBe(exportObjectKey(a, id));
    expect(objects.get(`clean/${last?.key ?? ''}`)).toEqual(plain);
    const audit = await q(
      `SELECT count(*)::int AS n FROM audit_events WHERE user_id = $1 AND action = 'export.download'`,
      [a],
    );
    expect(audit.rows).toEqual([{ n: 1 }]);
    // The copy's delete is scheduled with the download, for the copy it staged, after the link dies.
    const nonce = last?.key.split('/').at(-1)?.replace('.zip', '');
    const cleanup = await q(
      `SELECT payload FROM outbox WHERE user_id = $1 AND topic = 'workflow.export_download_cleanup'`,
      [a],
    );
    expect(cleanup.rows).toEqual([
      {
        payload: {
          userId: a,
          exportId: id,
          nonce,
          deleteAfterMs: clock.getTime() + 900_000,
          trace: {
            traceparent: expect.stringMatching(/^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/) as string,
          },
        },
      },
    ]);

    // Five downloads per export per hour; each one stages a copy.
    for (let i = 0; i < 4; i++) await svc().downloadExport(a, id);
    const staged = presigned.length;
    await expect(svc().downloadExport(a, id)).rejects.toMatchObject({ code: 'rate_limited' });
    expect(presigned.length).toBe(staged);
    const scheduled = await q(
      `SELECT count(*)::int AS n FROM outbox WHERE user_id = $1 AND topic = 'workflow.export_download_cleanup'`,
      [a],
    );
    expect(scheduled.rows).toEqual([{ n: 5 }]);

    clock = new Date(expiresAt.getTime() + 1);
    await expect(svc().downloadExport(a, id)).rejects.toMatchObject({ code: 'conflict' });
  });
});
