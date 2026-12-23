/**
 * T-728 D4/D5: the workers' side of the dev/test object store (DEV_OBJECT_DIR) and the local resume
 * extractor (RESUME_EXTRACT_LOCAL). Both are refused outside dev and test by config and by the
 * composition root. They implement the same ports as the S3 store and the sandbox Lambda, with the
 * same guards.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isOwnObjectKey } from '@autopilot/crypto';
import { openDevObjectDir, type DevObjectDir } from '@autopilot/files';
import { UPLOAD_KEY, type ScanStore } from '../files/scan-store.js';
import { ResumeFileRefused } from '../resume/errors.js';
import { runLocalSandbox } from '../resume/sandbox/run-local.js';
import { EXTRACT_LIMITS } from '../resume/sandbox/result.js';
import type { ResumeImportDeps } from '../resume/workflow.js';

/** Opens the directory once; every call waits for it. */
export function lazyDevObjectDir(root: string, origin: string): () => Promise<DevObjectDir> {
  let opened: Promise<DevObjectDir> | undefined;
  return () => (opened ??= openDevObjectDir(root, origin));
}

const guard = (key: string): string => {
  if (!UPLOAD_KEY.test(key)) throw new Error('scan store may only touch upload objects');
  return key;
};

/** The files.scan ports over the dev directory, with the S3 store's key guard. */
export function createDevScanStore(dir: () => Promise<DevObjectDir>): ScanStore {
  const read = async (key: string, versionId: string, start?: number, end?: number) => {
    const bytes = await (
      await dir()
    ).get('quarantine', guard(key), {
      versionId,
      ...(start === undefined || end === undefined ? {} : { start, end }),
    });
    if (bytes === null) throw new Error('the object store returned no body');
    return bytes;
  };
  return {
    async headVersion(key, versionId) {
      const meta = await (await dir()).head('quarantine', guard(key), versionId);
      return meta === null ? null : { sizeBytes: meta.sizeBytes };
    },
    readRange: (key, versionId, start, end) => read(key, versionId, start, end),
    async *stream(key, versionId) {
      yield await read(key, versionId);
    },
    async copyToClean(key, versionId, tags) {
      await (
        await dir()
      ).copy({ bucket: 'quarantine', key: guard(key), versionId }, { bucket: 'clean', key, tags });
    },
    async copyToReview(key, versionId) {
      await (
        await dir()
      ).copy(
        { bucket: 'quarantine', key: guard(key), versionId },
        { bucket: 'quarantine', key: `review/${key}` },
      );
    },
    async deleteVersion(key, versionId) {
      await (await dir()).delete('quarantine', guard(key), versionId);
    },
  };
}

/** createS3ResumeReader over the dev directory: same refusals, same one-byte-past-the-cap read. */
export function createDevResumeReader(
  dir: () => Promise<DevObjectDir>,
): ResumeImportDeps['readFile'] {
  return async (file) => {
    if (!isOwnObjectKey(file.userId, file.objectKey))
      throw new ResumeFileRefused('object key belongs to another user');
    if (file.dekEncrypted) throw new ResumeFileRefused('object is DEK-encrypted');
    const bytes = await (
      await dir()
    ).get('clean', file.objectKey, { start: 0, end: EXTRACT_LIMITS.maxInputBytes });
    if (bytes === null) throw new Error('empty object body');
    return bytes;
  };
}

/**
 * The sandbox Lambda's code run in the locked local child (run-local.ts: empty env, read access to
 * the bundle only, heap and wall-clock caps). The bundle is built once, on first use.
 */
export function createLocalExtractor(): ResumeImportDeps['extract'] {
  // A computed specifier, so the deployed bundle never inlines esbuild (a dev dependency): this
  // path only runs from source under tsx, in dev and test.
  const buildBundle = async (): Promise<string> => {
    const spec = new URL('../resume/sandbox/build.ts', import.meta.url).href;
    const mod = (await import(spec)) as { buildSandbox: (outDir: string) => Promise<string> };
    return mod.buildSandbox(mkdtempSync(join(tmpdir(), 'resume-sandbox-bundle-')));
  };
  let bundle: Promise<string> | undefined;
  return async (bytes, kind) => {
    if (bytes.byteLength > EXTRACT_LIMITS.maxInputBytes)
      return { ok: false, error: 'extraction_failed' };
    bundle ??= buildBundle();
    return runLocalSandbox(Buffer.from(bytes), kind, { bundle: await bundle });
  };
}
