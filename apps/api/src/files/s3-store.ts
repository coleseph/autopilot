import { contentDispositionAttachment } from './content-disposition';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  NoSuchKey,
  NotFound,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { MAX_SIGNED_URL_SECONDS } from '@autopilot/crypto';
import type { Bucket, ObjectStore } from './ports';

export interface S3StoreOptions {
  /** Virtual-hosted style (the default), so a download URL's host is `<bucket>.s3.<region>.amazonaws.com`. */
  client: S3Client;
  buckets: Record<Bucket, string>;
}

/** `a=b&c=d` for x-amz-tagging; keys and values are URL-encoded. */
const tagging = (tags: Readonly<Record<string, string>>): string =>
  Object.entries(tags)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

const guardTtl = (s: number): number => {
  if (s < 1 || s > MAX_SIGNED_URL_SECONDS) throw new Error('signed URL lifetime out of range');
  return s;
};

async function presignPut(
  client: S3StoreOptions['client'],
  bucketName: string,
  key: string,
  { contentType, sizeBytes, ttlSeconds, tags }: Parameters<ObjectStore['presignPut']>[2],
): ReturnType<ObjectStore['presignPut']> {
  const tagHeader = tags && Object.keys(tags).length > 0 ? tagging(tags) : null;
  const cmd = new PutObjectCommand({
    Bucket: bucketName,
    Key: key,
    ContentType: contentType,
    ContentLength: sizeBytes, // signed: the PUT must carry exactly the declared length
    ServerSideEncryption: 'aws:kms',
    ...(tagHeader === null ? {} : { Tagging: tagHeader }),
  });
  const signable = new Set(['content-type', 'content-length']);
  if (tagHeader !== null) signable.add('x-amz-tagging');
  const url = await getSignedUrl(client, cmd, {
    expiresIn: guardTtl(ttlSeconds),
    signableHeaders: signable,
    // Keep the tag a signed header (not a query parameter) so the client cannot drop it.
    ...(tagHeader === null ? {} : { unhoistableHeaders: new Set(['x-amz-tagging']) }),
  });
  return {
    url,
    headers: {
      'content-type': contentType,
      'content-length': String(sizeBytes),
      ...(tagHeader === null ? {} : { 'x-amz-tagging': tagHeader }),
    },
  };
}

/** S3 adapter. Uploads go to the quarantine bucket; downloads are attachments from the bucket's own regional host (TM-FIL-03, docs/design/T-702.md section 15). */
export function createS3Store({ client, buckets }: S3StoreOptions): ObjectStore {
  return {
    presignPut: (bucket, key, opts) => presignPut(client, buckets[bucket], key, opts),
    presignGet(bucket, key, { filename, ttlSeconds }) {
      const cmd = new GetObjectCommand({
        Bucket: buckets[bucket],
        Key: key,
        ResponseContentDisposition: contentDispositionAttachment(filename),
        ResponseContentType: 'application/octet-stream',
      });
      return getSignedUrl(client, cmd, { expiresIn: guardTtl(ttlSeconds) });
    },
    async head(bucket, key) {
      try {
        const res = await client.send(new HeadObjectCommand({ Bucket: buckets[bucket], Key: key }));
        // A bucket without versioning has no VersionId; the quarantine bucket is versioned (T-006).
        if (res.VersionId === undefined) throw new Error('the object store returned no VersionId');
        return { sizeBytes: res.ContentLength ?? 0, versionId: res.VersionId };
      } catch (err) {
        if (err instanceof NotFound || err instanceof NoSuchKey) return null;
        throw err;
      }
    },
    async get(bucket, key) {
      try {
        const res = await client.send(new GetObjectCommand({ Bucket: buckets[bucket], Key: key }));
        return (await res.Body?.transformToByteArray()) ?? null;
      } catch (err) {
        if (err instanceof NoSuchKey) return null;
        throw err;
      }
    },
    async put(bucket, key, bytes, opts) {
      const tags = opts?.tags;
      await client.send(
        new PutObjectCommand({
          Bucket: buckets[bucket],
          Key: key,
          Body: bytes,
          ServerSideEncryption: 'aws:kms',
          ...(tags && Object.keys(tags).length > 0 ? { Tagging: tagging(tags) } : {}),
        }),
      );
    },
    async delete(bucket, key) {
      await client.send(new DeleteObjectCommand({ Bucket: buckets[bucket], Key: key }));
    },
  };
}
