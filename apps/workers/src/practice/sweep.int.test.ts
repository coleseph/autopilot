/**
 * T-602 audio sweeper (AC 1) with a controlled age: a file at 23 h 29 min stays, a file at 23 h
 * 31 min goes, an upload that never completed or was never scanned or was quarantined is gone
 * too, a failed object delete keeps the row for the next run, and the run is audited.
 */
import { createDataAccess, type DataAccess } from '@autopilot/db';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AudioStore } from './audio-store.js';
import { createS3AudioStore } from './audio-store.js';
import { runAudioSweep } from './sweep.js';
import { runOptOutCheck } from './opt-out-check.js';

describe.skipIf(DATABASE_URL === undefined)('T-602 runAudioSweep', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const user = randomUUID();
  const deletedKeys: string[] = [];
  const failing = new Set<string>();
  const stt: { key: string; modified: Date }[] = [];
  const store: AudioStore = {
    deleteSttOlderThan: (cutoff) => {
      const old = stt.filter((o) => o.modified < cutoff);
      for (const o of old) stt.splice(stt.indexOf(o), 1);
      return Promise.resolve(old.length);
    },
    deleteEverywhere: (key) => {
      if (failing.has(key)) return Promise.reject(new Error('s3 down'));
      deletedKeys.push(key);
      return Promise.resolve();
    },
  };

  const file = async (purpose: string, age: string, scan: string | null) => {
    const key = `users/${user}/${purpose}/${randomUUID()}`;
    const id = (
      await tdb.pool.query<{ id: string }>(
        `INSERT INTO files (user_id, purpose, object_key, sha256, scan_status, created_at)
         VALUES ($1, $2, $3, 'x', $4, now() - $5::interval) RETURNING id`,
        [user, purpose, key, scan, age],
      )
    ).rows[0]?.id;
    return { id: id ?? '', key };
  };
  const exists = async (id: string) =>
    ((await tdb.pool.query('SELECT 1 FROM files WHERE id = $1', [id])).rowCount ?? 0) > 0;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = createDataAccess({
      connectionString: new URL(`/${tdb.name}`, DATABASE_URL).href,
      max: 4,
    });
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      'wos_sw',
      'sw@example.test',
    ]);
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('keeps 23 h 29 min, deletes 23 h 31 min and every older scan state (AC 1)', async () => {
    const young = await file('audio', '23 hours 29 minutes', 'clean');
    const old = await file('audio', '23 hours 31 minutes', 'clean');
    const pending = await file('audio', '30 hours', 'pending');
    const quarantined = await file('audio', '47 hours', 'quarantined');
    const neverCompleted = await file('audio', '25 hours', null);
    const resume = await file('resume', '900 hours', 'clean');
    const out = await runAudioSweep({ data, store });
    expect(out).toMatchObject({ deleted: 4, failed: 0, more: false });
    for (const f of [old, pending, quarantined, neverCompleted]) {
      expect(await exists(f.id)).toBe(false);
      expect(deletedKeys).toContain(f.key);
    }
    expect(await exists(young.id)).toBe(true);
    expect(await exists(resume.id)).toBe(true);
    expect(deletedKeys).not.toContain(young.key);
    const audit = await tdb.pool.query(
      "SELECT 1 FROM audit_events WHERE action = 'data.delete' AND actor = 'system:audio_sweep'",
    );
    expect(audit.rowCount).toBe(1);
    // Nothing older than 24 h survives one sweep; a second sweep is a no-op.
    expect(await runAudioSweep({ data, store })).toMatchObject({ deleted: 0 });
  });

  it('deletes Transcribe output older than 23 h 30 min and keeps younger output', async () => {
    const now = new Date();
    const at = (min: number) => new Date(now.getTime() - min * 60_000);
    stt.push(
      { key: 'stt/a.json', modified: at(23 * 60 + 29) },
      { key: 'stt/b.json', modified: at(23 * 60 + 31) },
    );
    const out = await runAudioSweep({ data, store, now: () => now });
    expect(out.deleted).toBe(1);
    expect(stt.map((o) => o.key)).toEqual(['stt/a.json']);
  });

  it('keeps the row when the object delete fails, and retries next run', async () => {
    const f = await file('audio', '26 hours', 'clean');
    failing.add(f.key);
    expect(await runAudioSweep({ data, store })).toMatchObject({ deleted: 0, failed: 1 });
    expect(await exists(f.id)).toBe(true);
    failing.clear();
    expect(await runAudioSweep({ data, store })).toMatchObject({ deleted: 1, failed: 0 });
    expect(await exists(f.id)).toBe(false);
  });

  it('unlinks a session that points at the file', async () => {
    const f = await file('audio', '26 hours', 'clean');
    const s = (
      await tdb.pool.query<{ id: string }>(
        `INSERT INTO practice_sessions (user_id, question_key, question_text, mode, status, audio_file_id)
         VALUES ($1, 'common:x', 'Q?', 'voice', 'failed', $2) RETURNING id`,
        [user, f.id],
      )
    ).rows[0]?.id;
    await runAudioSweep({ data, store });
    const row = (
      await tdb.pool.query<{ audio_file_id: string | null; audio_deleted_at: Date | null }>(
        'SELECT audio_file_id, audio_deleted_at FROM practice_sessions WHERE id = $1',
        [s],
      )
    ).rows[0];
    expect(row?.audio_file_id).toBeNull();
    expect(row?.audio_deleted_at).not.toBeNull();
  });
});

describe('createS3AudioStore', () => {
  type Call = { name: string; input: Record<string, unknown> };
  /** A fake S3 that answers ListObjectVersions from `versions` (per bucket) and records calls. */
  const fake = (
    versions: Record<
      string,
      { Key: string; VersionId: string; LastModified?: Date; marker?: boolean }[]
    >,
  ) => {
    const calls: Call[] = [];
    const client = {
      send: (cmd: { constructor: { name: string }; input: Record<string, unknown> }) => {
        calls.push({ name: cmd.constructor.name, input: cmd.input });
        if (cmd.constructor.name === 'ListObjectVersionsCommand') {
          const bucket = cmd.input['Bucket'] as string;
          const prefix = cmd.input['Prefix'] as string;
          const all = (versions[bucket] ?? []).filter((v) => v.Key.startsWith(prefix));
          return Promise.resolve({
            IsTruncated: false,
            Versions: all.filter((v) => v.marker !== true),
            DeleteMarkers: all.filter((v) => v.marker === true),
          });
        }
        return Promise.resolve({});
      },
    };
    const store = createS3AudioStore({
      client: client as never,
      quarantineBucket: 'q',
      cleanBucket: 'c',
    });
    const deletes = () =>
      calls
        .filter((c) => c.name === 'DeleteObjectCommand')
        .map(
          (c) =>
            `${String(c.input['Bucket'])}:${String(c.input['Key'])}@${String(c.input['VersionId'])}`,
        );
    return { store, calls, deletes };
  };
  const u = randomUUID();

  it('deletes every version and delete marker of the key in both buckets, and nothing else', async () => {
    const key = `users/${u}/audio/${randomUUID()}`;
    const { store, deletes } = fake({
      q: [
        { Key: key, VersionId: 'q1' },
        { Key: key, VersionId: 'q0', marker: true },
      ],
      c: [
        { Key: key, VersionId: 'c2' },
        { Key: key, VersionId: 'c1' },
        { Key: `${key}-other`, VersionId: 'x' },
      ],
    });
    await store.deleteEverywhere(key);
    expect(deletes()).toEqual([`q:${key}@q1`, `q:${key}@q0`, `c:${key}@c2`, `c:${key}@c1`]);
  });

  it('deletes every version of old stt output in the clean bucket only', async () => {
    const old = new Date('2026-12-18T00:00:00Z');
    const young = new Date('2026-12-19T11:00:00Z');
    const uuid = (n: number) => `0000000${n}-0000-4000-8000-000000000000`;
    const { store, calls, deletes } = fake({
      c: [
        { Key: `stt/${uuid(1)}.json`, VersionId: 'a2', LastModified: old },
        { Key: `stt/${uuid(1)}.json`, VersionId: 'a1', LastModified: old, marker: true },
        { Key: `stt/${uuid(2)}.json`, VersionId: 'b1', LastModified: young },
        { Key: 'stt/not-ours.txt', VersionId: 'n1', LastModified: old },
      ],
    });
    const n = await store.deleteSttOlderThan(new Date('2026-12-19T00:00:00Z'));
    expect(n).toBe(1);
    expect(deletes()).toEqual([`c:stt/${uuid(1)}.json@a2`, `c:stt/${uuid(1)}.json@a1`]);
    expect(calls[0]?.input['Prefix']).toBe('stt/');
    expect(calls[0]?.input['Bucket']).toBe('c');
  });

  it('refuses any other key', async () => {
    const { store, calls } = fake({});
    await expect(store.deleteEverywhere(`users/${u}/resume/${randomUUID()}`)).rejects.toThrow();
    await expect(store.deleteEverywhere('exports/x')).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});

describe.skipIf(DATABASE_URL === undefined)('T-602 voice health checks', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = createDataAccess({
      connectionString: new URL(`/${tdb.name}`, DATABASE_URL).href,
      max: 4,
    });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  const row = async (name: string) =>
    (
      await tdb.pool.query<{ ok: boolean; detail_code: string | null }>(
        'SELECT ok, detail_code FROM system_checks WHERE name = $1',
        [name],
      )
    ).rows[0];
  const ok = {
    send: () =>
      Promise.resolve({
        EffectivePolicy: {
          PolicyContent: JSON.stringify({
            services: { default: { opt_out_policy: { '@@assign': 'optOut' } } },
          }),
        },
      }),
  };
  const optedIn = {
    send: () =>
      Promise.resolve({
        EffectivePolicy: {
          PolicyContent: JSON.stringify({
            services: { default: { opt_out_policy: { '@@assign': 'optIn' } } },
          }),
        },
      }),
  };

  it('the opt-out check records ok, then not ok when the policy changes', async () => {
    expect(await runOptOutCheck({ data, organizations: ok as never })).toEqual({ ok: true });
    expect(await row('aws_ai_opt_out')).toMatchObject({ ok: true, detail_code: null });
    await runOptOutCheck({ data, organizations: optedIn as never });
    expect(await row('aws_ai_opt_out')).toMatchObject({ ok: false, detail_code: 'opted_in' });
  });

  it('a sweep records audio_sweep ok; a failed delete records not ok', async () => {
    const user = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      'w',
      'w@example.test',
    ]);
    await runAudioSweep({
      data,
      store: {
        deleteEverywhere: () => Promise.resolve(),
        deleteSttOlderThan: () => Promise.resolve(0),
      },
    });
    expect(await row('audio_sweep')).toMatchObject({ ok: true });
    await tdb.pool.query(
      `INSERT INTO files (user_id, purpose, object_key, sha256, created_at) VALUES ($1, 'audio', $2, 'x', now() - interval '30 hours')`,
      [user, `users/${user}/audio/${randomUUID()}`],
    );
    await runAudioSweep({
      data,
      store: {
        deleteEverywhere: () => Promise.reject(new Error('down')),
        deleteSttOlderThan: () => Promise.resolve(0),
      },
    });
    expect(await row('audio_sweep')).toMatchObject({ ok: false, detail_code: 'delete_failed' });
  });
});
