import { contentDispositionAttachment } from './content-disposition';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  NoSuchKey,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { MAX_SIGNED_URL_SECONDS } from '@autopilot/crypto';
import type { Bucket, ObjectStore } from './ports';

export interface S3StoreOptions {
  client: S3Client;
  /** Separate client whose endpoint is the files hostname (downloads only). */
  downloadClient: S3Client;
  buckets: Record<Bucket, string>;
}

/**
 * Practice audio (T-602, CO-14) carries the tag that both T-109 buckets expire after a day, on the
 * signed upload into quarantine and again on the clean copy, so the lifecycle backstop covers it
 * wherever it sits. Keys are `users/<uuid>/audio/<uuid>` (objectKeyFor).
 */
export const AUDIO_RETENTION_TAGGING = 'retention=24h';
const AUDIO_KEY = /^users\/[^/]+\/audio\/[^/]+$/u;
export const retentionTaggingFor = (key: string): string | undefined =>
  AUDIO_KEY.test(key) ? AUDIO_RETENTION_TAGGING : undefined;

const guardTtl = (s: number): number => {
  if (s < 1 || s > MAX_SIGNED_URL_SECONDS) throw new Error('signed URL lifetime out of range');
  return s;
};

/** S3 adapter. Uploads go to the quarantine bucket; downloads are attachments from the files hostname (TM-FIL-03). */
export function createS3Store({ client, downloadClient, buckets }: S3StoreOptions): ObjectStore {
  return {
    async presignPut(bucket, key, { contentType, sizeBytes, ttlSeconds }) {
      const tagging = retentionTaggingFor(key);
      const cmd = new PutObjectCommand({
        Bucket: buckets[bucket],
        Key: key,
        ContentType: contentType,
        ContentLength: sizeBytes, // signed: the PUT must carry exactly the declared length
        ServerSideEncryption: 'aws:kms',
        ...(tagging ? { Tagging: tagging } : {}),
      });
      const signed = ['content-type', 'content-length', ...(tagging ? ['x-amz-tagging'] : [])];
      const url = await getSignedUrl(client, cmd, {
        expiresIn: guardTtl(ttlSeconds),
        signableHeaders: new Set(signed),
        // Keep the tag a signed header, not a query parameter, so the client cannot drop it.
        ...(tagging ? { unhoistableHeaders: new Set(['x-amz-tagging']) } : {}),
      });
      return {
        url,
        headers: {
          'content-type': contentType,
          'content-length': String(sizeBytes),
          ...(tagging ? { 'x-amz-tagging': tagging } : {}),
        },
      };
    },
    presignGet(bucket, key, { filename, ttlSeconds }) {
      const cmd = new GetObjectCommand({
        Bucket: buckets[bucket],
        Key: key,
        ResponseContentDisposition: contentDispositionAttachment(filename),
        ResponseContentType: 'application/octet-stream',
      });
      return getSignedUrl(downloadClient, cmd, { expiresIn: guardTtl(ttlSeconds) });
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
    async put(bucket, key, bytes) {
      const tagging = retentionTaggingFor(key);
      await client.send(
        new PutObjectCommand({
          Bucket: buckets[bucket],
          Key: key,
          Body: bytes,
          ServerSideEncryption: 'aws:kms',
          ...(tagging ? { Tagging: tagging } : {}),
        }),
      );
    },
    async delete(bucket, key) {
      await client.send(new DeleteObjectCommand({ Bucket: buckets[bucket], Key: key }));
    },
  };
}
