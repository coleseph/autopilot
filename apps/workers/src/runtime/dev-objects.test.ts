/** T-728 D4/D5: the workers' dev object directory ports and the local extractor. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makePdf, RESUME_LINES } from '../resume/sandbox/__tests__/fixtures.js';
import {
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
