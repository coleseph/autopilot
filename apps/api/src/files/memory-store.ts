/**
 * In-process object store for dev and test boots without S3 (T-701). Objects live in memory and
 * vanish on restart; signed URLs point at a non-routable host. Refused outside dev and test.
 */
import type { Bucket, ObjectStore } from './ports.js';

export function createMemoryObjectStore(env: 'dev' | 'test' | 'staging' | 'prod'): ObjectStore {
  if (env !== 'dev' && env !== 'test')
    throw new Error('the in-memory object store is for dev and test only');
  const objects = new Map<string, Uint8Array>();
  const versions = new Map<string, number>();
  const k = (b: Bucket, key: string) => `${b}:${key}`;
  return {
    presignPut: (bucket, key, o) =>
      Promise.resolve({
        url: `https://objects.invalid/${bucket}/${encodeURI(key)}?expires=${String(o.ttlSeconds)}`,
        headers: { 'content-type': o.contentType, 'content-length': String(o.sizeBytes) },
      }),
    presignGet: (bucket, key, o) =>
      Promise.resolve(
        `https://files.invalid/${bucket}/${encodeURI(key)}?expires=${String(o.ttlSeconds)}`,
      ),
    head: (bucket, key) => {
      const bytes = objects.get(k(bucket, key));
      return Promise.resolve(
        bytes === undefined
          ? null
          : { sizeBytes: bytes.length, versionId: `v${String(versions.get(k(bucket, key)) ?? 1)}` },
      );
    },
    get: (bucket, key) => Promise.resolve(objects.get(k(bucket, key)) ?? null),
    put: (bucket, key, bytes) => {
      objects.set(k(bucket, key), bytes);
      versions.set(k(bucket, key), (versions.get(k(bucket, key)) ?? 0) + 1);
      return Promise.resolve();
    },
    delete: (bucket, key) => {
      objects.delete(k(bucket, key));
      return Promise.resolve();
    },
  };
}
