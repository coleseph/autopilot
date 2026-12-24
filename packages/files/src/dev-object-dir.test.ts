import { mkdtempSync, rmSync, symlinkSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  checkDevObjectKey,
  devTagString,
  DevObjectError,
  openDevObjectDir,
} from './dev-object-dir.js';

const ORIGIN = 'http://127.0.0.1:4100';
const KEY =
  'users/0190a0b0-0000-7000-8000-000000000001/resume/0190a0b0-0000-7000-8000-000000000002';
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'devobj-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});
const bytes = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array | null) => (b === null ? null : new TextDecoder().decode(b));

describe('dev object dir (T-728 D4)', () => {
  it('keeps versions, content type and tags, and reads ranges', async () => {
    const s = await openDevObjectDir(root, ORIGIN);
    const v1 = await s.put('quarantine', KEY, bytes('first'), {
      contentType: 'application/pdf',
      tags: { a: '1' },
    });
    const v2 = await s.put('quarantine', KEY, bytes('second'));
    expect([v1.versionId, v2.versionId]).toEqual(['v1', 'v2']);
    expect(await s.head('quarantine', KEY)).toMatchObject({ versionId: 'v2', sizeBytes: 6 });
    expect(await s.head('quarantine', KEY, 'v1')).toMatchObject({
      contentType: 'application/pdf',
      tags: { a: '1' },
    });
    expect(text(await s.get('quarantine', KEY, { versionId: 'v1', start: 1, end: 3 }))).toBe('irs');
    expect(await s.get('clean', KEY)).toBeNull();
    await s.delete('quarantine', KEY, 'v2');
    expect((await s.head('quarantine', KEY))?.versionId).toBe('v1');
    await s.delete('quarantine', KEY);
    expect(await s.head('quarantine', KEY)).toBeNull();
  });

  it('two users writing at once both succeed (T-810: the folders are made by whoever comes first)', async () => {
    const s = await openDevObjectDir(root, ORIGIN);
    const keys = [1, 2, 3, 4].map(
      (n) =>
        `users/0190a0b0-0000-7000-8000-00000000000${String(n)}/resume/0190a0b0-0000-7000-8000-00000000001${String(n)}`,
    );
    const out = await Promise.allSettled(
      keys.map((k) => s.put('clean', k, bytes(k), { contentType: 'application/pdf' })),
    );
    expect(out.map((o) => o.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled', 'fulfilled']);
    for (const k of keys) expect(text(await s.get('clean', k))).toBe(k);
  });

  it('copies a pinned version across buckets with replaced tags', async () => {
    const s = await openDevObjectDir(root, ORIGIN);
    await s.put('quarantine', KEY, bytes('pinned'), {
      contentType: 'application/pdf',
      tags: { x: 'y' },
    });
    await s.put('quarantine', KEY, bytes('later'));
    await s.copy(
      { bucket: 'quarantine', key: KEY, versionId: 'v1' },
      { bucket: 'clean', key: KEY, tags: { purpose: 'resume' } },
    );
    expect(text(await s.get('clean', KEY))).toBe('pinned');
    expect(await s.head('clean', KEY)).toMatchObject({
      contentType: 'application/pdf',
      tags: { purpose: 'resume' },
    });
  });

  it('honours If-None-Match and the size cap', async () => {
    const s = await openDevObjectDir(root, ORIGIN);
    await s.put('clean', KEY, bytes('a'), { ifNoneMatch: '*' });
    await expect(s.put('clean', KEY, bytes('b'), { ifNoneMatch: '*' })).rejects.toMatchObject({
      code: 'precondition_failed',
    });
    await expect(s.put('clean', 'big', new Uint8Array(64 * 1024 * 1024 + 1))).rejects.toMatchObject(
      { code: 'too_large' },
    );
  });

  it.each([
    '',
    '/abs',
    'a//b',
    'a/./b',
    'a/../b',
    '..',
    'a\\b',
    'a\0b',
    'a/b/',
    'a b',
    'x/v1',
    'x/m2.json',
  ])('refuses the key %j', (key) => {
    expect(() => checkDevObjectKey(key)).toThrow(DevObjectError);
  });

  it('refuses a planted symlink on the way to an object, and a symlinked version file', async () => {
    const s = await openDevObjectDir(root, ORIGIN);
    const outside = mkdtempSync(join(tmpdir(), 'devobj-out-'));
    try {
      symlinkSync(outside, join(root, 'clean', 'users'));
      await expect(s.put('clean', KEY, bytes('x'))).rejects.toMatchObject({ code: 'symlink' });
      await expect(s.get('clean', KEY)).rejects.toMatchObject({ code: 'symlink' });
      const dir = join(root, 'quarantine', 'k');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(outside, 'secret'), 'secret');
      writeFileSync(
        join(dir, 'm1.json'),
        JSON.stringify({ versionId: 'v1', sizeBytes: 6, contentType: 'x', tags: {} }),
      );
      symlinkSync(join(outside, 'secret'), join(dir, 'v1'));
      await expect(s.get('quarantine', 'k')).rejects.toMatchObject({ code: 'symlink' });
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('serves a presigned PUT only with the signed type, length and tags, before expiry', async () => {
    let t = 1_000_000_000_000;
    const s = await openDevObjectDir(root, ORIGIN, () => t);
    const tags = { purpose: 'resume', b: '2' };
    const url = new URL(
      await s.presign('PUT', 'quarantine', KEY, {
        ttlSeconds: 60,
        contentType: 'application/pdf',
        sizeBytes: 4,
        tags,
      }),
    );
    expect(url.origin).toBe(ORIGIN);
    const ok = { 'content-type': 'application/pdf', 'x-amz-tagging': devTagString(tags) };
    expect(
      (await s.serve('PUT', url, { ...ok, 'content-type': 'text/html' }, bytes('%PDF'))).status,
    ).toBe(403);
    expect((await s.serve('PUT', url, ok, bytes('%PDF-'))).status).toBe(403);
    expect((await s.serve('PUT', url, { ...ok, 'x-amz-tagging': '' }, bytes('%PDF'))).status).toBe(
      403,
    );
    const forged = new URL(url);
    forged.searchParams.set('len', '5');
    expect((await s.serve('PUT', forged, ok, bytes('%PDF-'))).status).toBe(403);
    const other = new URL(url.href.replace('/quarantine/', '/clean/'));
    expect((await s.serve('PUT', other, ok, bytes('%PDF'))).status).toBe(403);
    expect((await s.serve('PUT', url, ok, bytes('%PDF'))).status).toBe(200);
    expect(await s.head('quarantine', KEY)).toMatchObject({
      sizeBytes: 4,
      contentType: 'application/pdf',
      tags,
    });
    t += 61_000;
    expect((await s.serve('PUT', url, ok, bytes('%PDF'))).status).toBe(403);
  });

  it('serves a presigned GET as an attachment, and a second process verifies the same URLs', async () => {
    const a = await openDevObjectDir(root, ORIGIN);
    await a.put('clean', KEY, bytes('doc'));
    const url = new URL(
      await a.presign('GET', 'clean', KEY, { ttlSeconds: 60, filename: 'cv".pdf' }),
    );
    const b = await openDevObjectDir(root, ORIGIN);
    const res = await b.serve('GET', url, {}, new Uint8Array());
    expect(res.status).toBe(200);
    expect(text(res.body ?? null)).toBe('doc');
    expect(res.headers?.['content-disposition']).toBe('attachment; filename="cv_.pdf"');
  });
});
