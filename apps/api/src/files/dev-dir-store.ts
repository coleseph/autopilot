/**
 * T-728 D4: the API's ObjectStore over the dev/test object directory (DEV_OBJECT_DIR), shared with
 * the workers so uploads, scans, imports and rendered files cross processes as they do on S3.
 * Presigned URLs point at the fixture network origin, whose /objects route checks the signature,
 * content type, length and tags before it stores anything. Refused outside dev and test.
 */
import { devTagString, openDevObjectDir, type DevObjectDir } from '@autopilot/files';
import type { ObjectStore } from './ports.js';

export function createDevDirObjectStore(
  env: 'dev' | 'test' | 'staging' | 'prod',
  root: string,
  origin: string,
): ObjectStore {
  if (env !== 'dev' && env !== 'test')
    throw new Error('the dev object directory is for dev and test only');
  let opened: Promise<DevObjectDir> | undefined;
  const dir = () => (opened ??= openDevObjectDir(root, origin));
  return {
    async presignPut(bucket, key, o) {
      const url = await (
        await dir()
      ).presign('PUT', bucket, key, {
        ttlSeconds: o.ttlSeconds,
        contentType: o.contentType,
        sizeBytes: o.sizeBytes,
        ...(o.tags === undefined ? {} : { tags: o.tags }),
      });
      const headers: Record<string, string> = {
        'content-type': o.contentType,
        'content-length': String(o.sizeBytes),
      };
      if (o.tags !== undefined && Object.keys(o.tags).length > 0)
        headers['x-amz-tagging'] = devTagString(o.tags);
      return { url, headers };
    },
    async presignGet(bucket, key, o) {
      return (await dir()).presign('GET', bucket, key, {
        ttlSeconds: o.ttlSeconds,
        filename: o.filename,
      });
    },
    async head(bucket, key) {
      const meta = await (await dir()).head(bucket, key);
      return meta === null ? null : { sizeBytes: meta.sizeBytes, versionId: meta.versionId };
    },
    async get(bucket, key) {
      return (await dir()).get(bucket, key);
    },
    async put(bucket, key, bytes, opts) {
      await (
        await dir()
      ).put(bucket, key, bytes, opts?.tags === undefined ? {} : { tags: opts.tags });
    },
    async delete(bucket, key) {
      await (await dir()).delete(bucket, key);
    },
  };
}
