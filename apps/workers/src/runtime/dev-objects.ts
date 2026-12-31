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
import type { SharedObjectWriter } from '@autopilot/sending';
import { sharedWriter } from '@autopilot/sending';
import { UPLOAD_KEY, type ScanStore } from '../files/scan-store.js';
import type { ObjectEraser } from '../privacy/deletion.js';
import { isExportObjectKey } from '../privacy/export-store.js';
import type { ExportStore } from '../privacy/export.js';
import { isUserObjectPrefix, UnsafePrefixError } from '../privacy/object-eraser.js';
import { ResumeFileRefused } from '../resume/errors.js';
import { runLocalSandbox } from '../resume/sandbox/run-local.js';
import { localOnly, type WorkerCtx } from './boot-context.js';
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
 * createS3ExportStore over the dev directory (T-810): the user's files and the sealed archive live
 * in the clean bucket, where the API's download route reads them; deletes only export objects.
 */
export function createDevExportStore(dir: () => Promise<DevObjectDir>): ExportStore {
  return {
    get: async (objectKey) => (await dir()).get('clean', objectKey),
    async put(objectKey, body) {
      await (await dir()).put('clean', objectKey, body);
    },
    async delete(objectKey) {
      if (!isExportObjectKey(objectKey))
        throw new Error('export store may only delete export objects');
      await (await dir()).delete('clean', objectKey);
    },
  };
}

/** createS3SharedWriter over the dev directory (T-969): the same key guard. */
export const createDevSharedWriter = (dir: () => Promise<DevObjectDir>): SharedObjectWriter =>
  sharedWriter(async (objectKey, sealed) => {
    await (await dir()).put('clean', objectKey, sealed);
  });

/** createS3ObjectEraser over the dev directory (T-810): same prefix check, both buckets. */
export function createDevObjectEraser(dir: () => Promise<DevObjectDir>): ObjectEraser {
  return {
    async deleteByPrefix(prefix) {
      if (!isUserObjectPrefix(prefix)) throw new UnsafePrefixError();
      const d = await dir();
      return (await d.deletePrefix('quarantine', prefix)) + (await d.deletePrefix('clean', prefix));
    },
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

const devDirs = new WeakMap<WorkerCtx, ReturnType<typeof lazyDevObjectDir>>();

/** T-728 D4: the dev/test object directory, opened once per process; undefined when not set. */
export function devObjects(ctx: WorkerCtx): ReturnType<typeof lazyDevObjectDir> | undefined {
  const { DEV_OBJECT_DIR: root, FIXTURE_NETWORK_ORIGIN: origin } = ctx.cfg;
  if (root === undefined || origin === undefined) return undefined;
  localOnly(ctx, 'the dev object directory', 'dev-object-dir');
  let dir = devDirs.get(ctx);
  if (dir === undefined) {
    dir = lazyDevObjectDir(root, origin);
    devDirs.set(ctx, dir);
  }
  return dir;
}
