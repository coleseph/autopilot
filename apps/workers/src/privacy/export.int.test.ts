/**
 * T-210 export archive on real Postgres (design section 6, tests 2-3): the archive has a file per
 * user-owned table with exactly the user's rows, S3 answers decrypted, job context only next to
 * the user's own applications, no other user's rows; the stored object is ciphertext bound to the
 * user and export; a missing key fails closed and stores nothing.
 */
import { originIt } from '@autopilot/observability/testing';
import { buildExportPlan, exportTempKey, fileObjectRef } from '@autopilot/core';
import { KeyUnavailableError, StagingKey, UserKey } from '@autopilot/crypto';
import { encryptField, resumeTextRef, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import {
  deleteDownloadCopy,
  exportArchiveRef,
  expireExport,
  exportObjectKey,
  runExport,
  type ExportDeps,
  type ExportRow,
} from './export.js';

const it = originIt(vitestIt);

/** Reads a STORE-only ZIP (what buildZip writes) from its central directory. */
function readZip(bytes: Uint8Array): Map<string, string> {
  const buf = Buffer.from(bytes);
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  const out = new Map<string, string>();
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + size);
    out.set(name, (method === 0 ? raw : inflateRawSync(raw)).toString('utf8'));
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return out;
}

describe.skipIf(DATABASE_URL === undefined)('data export archive (T-210 part 5)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const a = randomUUID();
  const b = randomUUID();
  const keyA = new UserKey(a, 1, randomBytes(32));
  const stored = new Map<string, Uint8Array>();
  let jobId = '';
  let resumeId = '';

  const q = (text: string, params: unknown[] = []) => tdb.pool.query(text, params);
  const one = async (text: string, params: unknown[] = []) =>
    ((await q(text, params)).rows[0] as { id: string }).id;
  const queued = (userId: string) =>
    one(
      "INSERT INTO export_jobs (user_id, status, expires_at) VALUES ($1, 'queued', now()) RETURNING id",
      [userId],
    );
  const deps = (over: Partial<ExportDeps> = {}): ExportDeps => ({
    data,
    keyring: {
      get: (id) =>
        id === a ? Promise.resolve(keyA) : Promise.reject(new KeyUnavailableError('no key')),
    },
    store: {
      get: (k) => Promise.resolve(stored.get(k) ?? null),
      put: (k, body) => {
        stored.set(k, body);
        return Promise.resolve();
      },
      delete: (k) => {
        stored.delete(k);
        return Promise.resolve();
      },
    },
    now: () => new Date('2026-12-19T12:00:00Z'),
    ...over,
  });

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'privacy', { max: 4 });
    for (const id of [a, b])
      await q(
        `INSERT INTO users (id, workos_user_id, email, wrapped_dek) VALUES ($1,$2,$3, decode('aa','hex'))`,
        [id, `wos_${id}`, `${id}@example.test`],
      );
    const intent = await one(
      "INSERT INTO question_intents (key, version, label, risk_class, sensitivity, answer_type) VALUES ('eeo_gender', 1, 'Gender', 'risky', 'S3', 'single_select') RETURNING id",
    );
    const answerId = randomUUID();
    const enc = encryptField(
      keyA,
      { userId: a, table: 'answers', column: 'enc_value', rowId: answerId },
      ['female'],
    );
    await q(
      "INSERT INTO answers (id, user_id, intent_id, enc_value, source) VALUES ($1, $2, $3, $4, 'user')",
      [answerId, a, intent, Buffer.from(enc)],
    );
    const company = await one(
      "INSERT INTO companies (name) VALUES ('Example Payments') RETURNING id",
    );
    jobId = await one(
      "INSERT INTO jobs (title, company_id, canonical_url, terms_flags) VALUES ('Backend Engineer', $1, 'https://boards.example.test/1', $2::jsonb) RETURNING id",
      [company, JSON.stringify(TEST_TERMS_FLAGS)],
    );
    await q(
      "INSERT INTO applications (user_id, job_id, state, ats) VALUES ($1, $2, 'queued', 'greenhouse')",
      [a, jobId],
    );
    // Files: a sealed resume, a plain writing sample, a trace (never exported) and a quarantined
    // upload (never exported); b's resume must not appear in a's archive.
    const addFile = async (
      user: string,
      purpose: string,
      scan: string,
      name: string,
      body: Uint8Array,
      sealed: boolean,
    ) => {
      const id = randomUUID();
      const objectKey = `${purpose}/${user}/${id}`;
      stored.set(objectKey, sealed ? keyA.encrypt(fileObjectRef(user, id), body) : body);
      await q(
        `INSERT INTO files (id, user_id, purpose, object_key, original_filename, sha256, scan_status, dek_encrypted)
         VALUES ($1,$2,$3,$4,$5,'00',$6,$7)`,
        [id, user, purpose, objectKey, name, scan, sealed],
      );
      return id;
    };
    const te = new TextEncoder();
    resumeId = await addFile(a, 'resume', 'clean', '../My Résumé.pdf', te.encode('RESUME-A'), true);
    await addFile(a, 'writing_sample', 'clean', 'sample.txt', te.encode('SAMPLE-A'), false);
    await addFile(a, 'trace', 'clean', 'trace.zip', te.encode('TRACE-A'), true);
    await addFile(a, 'resume', 'quarantined', 'bad.pdf', te.encode('BAD-A'), false);
    await addFile(b, 'resume', 'clean', 'b.pdf', te.encode('RESUME-B'), false);
    for (const id of [a, b])
      await q(`INSERT INTO notifications (user_id, channel, kind) VALUES ($1,'email',$2)`, [
        id,
        `kind_${id === a ? 'a' : 'b'}`,
      ]);
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('archives every user-owned table with only the user’s rows, decrypted, and seals it', async () => {
    const exportId = await queued(a);
    const out = await runExport(deps(), a, exportId);
    expect(out.objectKey).toBe(exportObjectKey(a, exportId));
    expect(out.expiresAt.toISOString()).toBe('2026-12-26T12:00:00.000Z');

    const sealed = stored.get(out.objectKey);
    if (sealed === undefined) throw new Error('nothing stored');
    // The stored object is ciphertext: no table name or user id in clear.
    expect(Buffer.from(sealed).includes(Buffer.from('manifest.json'))).toBe(false);
    expect(Buffer.from(sealed).includes(Buffer.from(b))).toBe(false);
    const files = readZip(keyA.decrypt(exportArchiveRef(a, exportId), sealed));

    const plan = buildExportPlan().filter((t) => t.excluded === undefined);
    expect([...files.keys()].filter((n) => !n.startsWith('files/')).sort()).toEqual(
      ['manifest.json', ...plan.map((t) => `tables/${t.table}.json`)].sort(),
    );
    const table = (name: string) =>
      JSON.parse(files.get(`tables/${name}.json`) ?? '[]') as ExportRow[];
    expect(table('answers').map((r) => r['enc_value'])).toEqual([['female']]);
    expect(table('notifications').map((r) => r['kind'])).toEqual(['kind_a']);
    expect(table('users').map((r) => r['id'])).toEqual([a]);
    expect(table('users')[0]).not.toHaveProperty('wrapped_dek');
    expect(table('applications')[0]?.['job']).toEqual({
      jobId,
      title: 'Backend Engineer',
      companyName: 'Example Payments',
      canonicalUrl: 'https://boards.example.test/1',
    });
    const everything = [...files.values()].join('\n');
    expect(everything).not.toContain(b);
    expect(everything).not.toContain('kind_b');

    const manifest = JSON.parse(files.get('manifest.json') ?? '{}') as {
      tables: Record<string, number>;
      omitted: { table: string }[];
    };
    expect(manifest.tables['answers']).toBe(1);
    expect(manifest.omitted.some((o) => o.table === 'attempt_traces')).toBe(true);
    const status = await q('SELECT status FROM export_jobs WHERE id = $1', [exportId]);
    expect(status.rows[0]).toEqual({ status: 'ready' });

    // Files: decrypted resume and plain sample only, under zip-safe names.
    expect(files.get(`files/${resumeId}-My_R_sum_.pdf`)).toBe('RESUME-A');
    expect([...files.keys()].filter((n) => n.startsWith('files/'))).toHaveLength(2);
    expect(everything).not.toContain('TRACE-A');
    expect(everything).not.toContain('BAD-A');
    expect(everything).not.toContain('RESUME-B');
    expect((JSON.parse(files.get('manifest.json') ?? '{}') as { files: number }).files).toBe(2);

    // Ready notification enqueued once, in the same transaction, ids only.
    const outbox = await q(
      `SELECT topic, payload, idempotency_key FROM outbox WHERE topic = 'notify.export_ready' AND user_id = $1`,
      [a],
    );
    expect(outbox.rows).toEqual([
      {
        topic: 'notify.export_ready',
        payload: {
          exportId,
          userId: a,
          trace: {
            traceparent: expect.stringMatching(/^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/) as string,
          },
        },
        idempotency_key: `export_ready:${exportId}`,
      },
    ]);
  });

  it('withholds resume text still under its import staging key, and says so in the manifest (T-810)', async () => {
    // The first day after an upload: the worker staged the extracted text under a per-import key
    // that only the API can open (ADR-0026). The resume itself is in the archive as a file.
    const staged = randomUUID();
    const promoted = randomUUID();
    const stagingKey = new StagingKey(a, staged, randomBytes(32));
    await q(
      `INSERT INTO resume_imports (id, user_id, status, enc_extracted_text, wrapped_key, staged_at)
       VALUES ($1, $2, 'review', $3, decode('bb','hex'), now())`,
      [staged, a, Buffer.from(stagingKey.encrypt(resumeTextRef(a, staged), 'STAGED-TEXT'))],
    );
    await q(
      `INSERT INTO resume_imports (id, user_id, status, enc_extracted_text) VALUES ($1, $2, 'done', $3)`,
      [promoted, a, Buffer.from(encryptField(keyA, resumeTextRef(a, promoted), 'PROMOTED-TEXT'))],
    );
    try {
      const exportId = await queued(a);
      const out = await runExport(deps(), a, exportId);
      const sealed = stored.get(out.objectKey);
      if (sealed === undefined) throw new Error('nothing stored');
      const files = readZip(keyA.decrypt(exportArchiveRef(a, exportId), sealed));
      const imports = JSON.parse(files.get('tables/resume_imports.json') ?? '[]') as ExportRow[];
      const text = (id: string) => imports.find((r) => r['id'] === id)?.['enc_extracted_text'];
      expect(text(promoted)).toBe('PROMOTED-TEXT');
      expect(text(staged)).toBeNull();
      expect([...files.values()].join('\n')).not.toContain('STAGED-TEXT');
      const manifest = JSON.parse(files.get('manifest.json') ?? '{}') as { withheld?: unknown };
      expect(manifest.withheld).toEqual([
        {
          table: 'resume_imports',
          column: 'enc_extracted_text',
          rows: 1,
          reason: 'staged_import_text',
          note: 'Text from a resume uploaded in the last 24 hours is still pending. The resume file itself is in this archive.',
        },
      ]);
    } finally {
      await q('DELETE FROM resume_imports WHERE id = ANY($1)', [[staged, promoted]]);
    }
  });

  it('still fails closed on any other ciphertext it cannot open (T-810)', async () => {
    const id = randomUUID();
    const otherKey = new UserKey(a, 1, randomBytes(32));
    await q(
      `INSERT INTO resume_imports (id, user_id, status, enc_extracted_text) VALUES ($1, $2, 'done', $3)`,
      [id, a, Buffer.from(encryptField(otherKey, resumeTextRef(a, id), 'WRONG-KEY'))],
    );
    try {
      const exportId = await queued(a);
      const before = stored.size;
      await expect(runExport(deps(), a, exportId)).rejects.toThrow();
      expect(stored.size).toBe(before);
      const status = await q('SELECT status FROM export_jobs WHERE id = $1', [exportId]);
      expect(status.rows[0]).toEqual({ status: 'failed' });
    } finally {
      await q('DELETE FROM resume_imports WHERE id = $1', [id]);
    }
  });

  it('fails closed when a file object is missing: status failed, nothing stored', async () => {
    const exportId = await queued(a);
    const key = [...stored.keys()].find((k) => k.startsWith('writing_sample/'));
    if (key === undefined) throw new Error('fixture missing');
    const body = stored.get(key);
    stored.delete(key);
    try {
      await expect(runExport(deps(), a, exportId)).rejects.toThrow('file object missing');
    } finally {
      if (body !== undefined) stored.set(key, body);
    }
    expect(stored.has(exportObjectKey(a, exportId))).toBe(false);
    const status = await q('SELECT status FROM export_jobs WHERE id = $1', [exportId]);
    expect(status.rows[0]).toEqual({ status: 'failed' });
    const notified = await q(`SELECT count(*)::int AS n FROM outbox WHERE idempotency_key = $1`, [
      `export_ready:${exportId}`,
    ]);
    expect(notified.rows).toEqual([{ n: 0 }]);
  });

  it('deletes a staged download copy by ids only', async () => {
    const exportId = randomUUID();
    const nonce = randomUUID();
    const tmp = exportTempKey(a, exportId, nonce);
    stored.set(tmp, new Uint8Array([1]));
    await deleteDownloadCopy(deps(), a, exportId, nonce);
    expect(stored.has(tmp)).toBe(false);
    await expect(deleteDownloadCopy(deps(), a, exportId, '../x')).rejects.toThrow('nonce');
  });

  it('fails closed when the key cannot be unwrapped: status failed, nothing stored', async () => {
    const exportId = await queued(b);
    await expect(runExport(deps(), b, exportId)).rejects.toBeInstanceOf(KeyUnavailableError);
    expect(stored.has(exportObjectKey(b, exportId))).toBe(false);
    const status = await q('SELECT status FROM export_jobs WHERE id = $1', [exportId]);
    expect(status.rows[0]).toEqual({ status: 'failed' });
  });

  it('refuses an export that is not queued, and another user’s export', async () => {
    const exportId = await queued(a);
    await q("UPDATE export_jobs SET status = 'ready' WHERE id = $1", [exportId]);
    await expect(runExport(deps(), a, exportId)).rejects.toThrow('not queued');
    const other = await queued(a);
    await expect(runExport(deps(), b, other)).rejects.toThrow('not queued');
  });

  it('expires a ready archive once: object deleted, status expired, other users untouched', async () => {
    const exportId = await queued(a);
    const out = await runExport(deps(), a, exportId);
    expect(stored.has(out.objectKey)).toBe(true);
    // Another user's id cannot expire a's export.
    expect(await expireExport(deps(), b, exportId)).toBe(false);
    expect((await q('SELECT status FROM export_jobs WHERE id = $1', [exportId])).rows[0]).toEqual({
      status: 'ready',
    });
    expect(await expireExport(deps(), a, exportId)).toBe(true);
    expect(stored.has(out.objectKey)).toBe(false);
    expect((await q('SELECT status FROM export_jobs WHERE id = $1', [exportId])).rows[0]).toEqual({
      status: 'expired',
    });
    // A replayed step is harmless.
    expect(await expireExport(deps(), a, exportId)).toBe(false);
  });
});
