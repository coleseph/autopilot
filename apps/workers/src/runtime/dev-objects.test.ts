/** T-728 D4/D5: the workers' dev object directory ports and the local extractor. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makePdf, RESUME_LINES } from '../resume/sandbox/__tests__/fixtures.js';
import { UnsafePrefixError } from '../privacy/object-eraser.js';
import {
  createDevExportStore,
  createDevObjectEraser,
  createDevResumeReader,
  createDevScanStore,
  createLocalExtractor,
  lazyDevObjectDir,
} from './dev-objects.js';

const USER = '0190a0b0-0000-7000-8000-000000000001';
const KEY = `users/${USER}/resume/0190a0b0-0000-7000-8000-000000000002`;
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'devobj-w-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('dev object ports (T-728)', () => {
  it('scans a pinned quarantine version and promotes it for the resume reader', async () => {
    const dir = lazyDevObjectDir(root, 'http://127.0.0.1:4100');
    const pdf = new TextEncoder().encode('%PDF-1.4 hello');
    const v1 = await (await dir()).put('quarantine', KEY, pdf, { contentType: 'application/pdf' });
    const scan = createDevScanStore(dir);
    expect(await scan.headVersion(KEY, v1.versionId)).toEqual({ sizeBytes: pdf.length });
    expect(await scan.readRange(KEY, v1.versionId, 0, 3)).toEqual(pdf.subarray(0, 4));
    await scan.copyToClean(KEY, v1.versionId, { purpose: 'resume' });
    await scan.deleteVersion(KEY, v1.versionId);
    expect(await scan.headVersion(KEY, v1.versionId)).toBeNull();

    const read = createDevResumeReader(dir);
    const file = { userId: USER, objectKey: KEY, dekEncrypted: false };
    expect(await read(file as never)).toEqual(pdf);
    await expect(read({ ...file, dekEncrypted: true } as never)).rejects.toThrow('DEK');
    await expect(
      read({ ...file, userId: '0190a0b0-0000-7000-8000-000000000009' } as never),
    ).rejects.toThrow('another user');
  });

  it('the scan store only touches upload keys', async () => {
    const scan = createDevScanStore(lazyDevObjectDir(root, 'http://127.0.0.1:4100'));
    await expect(scan.headVersion('users/x/../../etc', 'v1')).rejects.toThrow('upload objects');
  });

  it('the export store reads files and writes archives in the clean bucket, and deletes only exports (T-810)', async () => {
    const dir = lazyDevObjectDir(root, 'http://127.0.0.1:4100');
    await (await dir()).put('clean', KEY, new TextEncoder().encode('resume'));
    const store = createDevExportStore(dir);
    expect(new TextDecoder().decode((await store.get(KEY)) ?? new Uint8Array())).toBe('resume');
    expect(await store.get(`users/${USER}/missing`)).toBeNull();
    const archive = `exports/${USER}/0190a0b0-0000-7000-8000-000000000003.zip.sealed`;
    await store.put(archive, new Uint8Array([1, 2, 3]));
    expect(await (await dir()).get('clean', archive)).toEqual(new Uint8Array([1, 2, 3]));
    await store.delete(archive);
    expect(await (await dir()).get('clean', archive)).toBeNull();
    await expect(store.delete(KEY)).rejects.toThrow('only delete export objects');
    expect(await store.get(KEY)).not.toBeNull();
  });

  it('the eraser deletes a user prefix in both buckets and refuses any other prefix (T-810)', async () => {
    const dir = lazyDevObjectDir(root, 'http://127.0.0.1:4100');
    const other = 'users/0190a0b0-0000-7000-8000-000000000009/resume/x';
    await (await dir()).put('quarantine', KEY, new Uint8Array([1]));
    await (await dir()).put('clean', KEY, new Uint8Array([2]));
    await (await dir()).put('clean', other, new Uint8Array([3]));
    const eraser = createDevObjectEraser(dir);
    expect(await eraser.deleteByPrefix(`users/${USER}/`)).toBe(2);
    expect(await (await dir()).get('clean', KEY)).toBeNull();
    expect(await (await dir()).get('quarantine', KEY)).toBeNull();
    expect(await (await dir()).get('clean', other)).toEqual(new Uint8Array([3]));
    for (const bad of ['users/', 'users/x/', `users/${USER}`, `files/${USER}/`])
      await expect(eraser.deleteByPrefix(bad), bad).rejects.toBeInstanceOf(UnsafePrefixError);
  });

  it('extracts text in the locked local sandbox child', { timeout: 120_000 }, async () => {
    const extract = createLocalExtractor();
    const out = await extract(makePdf([RESUME_LINES]), 'pdf');
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.text).toContain(RESUME_LINES[0]);
    expect(await extract(new Uint8Array(30 * 1024 * 1024), 'pdf')).toEqual({
      ok: false,
      error: 'extraction_failed',
    });
  });
});
