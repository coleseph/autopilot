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

const guardTtl = (s: number): number => {
  if (s < 1 || s > MAX_SIGNED_URL_SECONDS) throw new Error('signed URL lifetime out of range');
  return s;
};

/** S3 adapter. Uploads go to the quarantine bucket; downloads are attachments from the files hostname (TM-FIL-03). */
export function createS3Store({ client, downloadClient, buckets }: S3StoreOptions): ObjectStore {
  return {
    async presignPut(bucket, key, { contentType, sizeBytes, ttlSeconds }) {
      const cmd = new PutObjectCommand({
        Bucket: buckets[bucket],
        Key: key,
        ContentType: contentType,
        ContentLength: sizeBytes, // signed: the PUT must carry exactly the declared length
        ServerSideEncryption: 'aws:kms',
      });
      const url = await getSignedUrl(client, cmd, {
        expiresIn: guardTtl(ttlSeconds),
        signableHeaders: new Set(['content-type', 'content-length']),
      });
      return { url, headers: { 'content-type': contentType, 'content-length': String(sizeBytes) } };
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
      await client.send(
        new PutObjectCommand({
          Bucket: buckets[bucket],
          Key: key,
          Body: bytes,
          ServerSideEncryption: 'aws:kms',
        }),
      );
    },
    async delete(bucket, key) {
      await client.send(new DeleteObjectCommand({ Bucket: buckets[bucket], Key: key }));
    },
  };
}
