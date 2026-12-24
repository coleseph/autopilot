/**
 * S3 adapter for the export worker (T-210). Reads the user's file objects, writes the sealed
 * archive and deletes archives and download copies. The workers role may delete only under
 * `exports/` and `exports-tmp/` (infra ExportObjectsDelete), so a bug here cannot remove a document.
 */
import {
  DeleteObjectCommand,
  GetObjectCommand,
  NoSuchKey,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import type { ExportStore } from './export.js';

export interface S3ExportStoreOptions {
  readonly client: Pick<S3Client, 'send'>;
  /** The documents bucket (the API's `clean` bucket). */
  readonly bucket: string;
}

const DELETABLE = /^exports(-tmp)?\//u;

/** The only keys an export store may delete: archives and download copies. */
export const isExportObjectKey = (key: string): boolean => DELETABLE.test(key);

export function createS3ExportStore({ client, bucket }: S3ExportStoreOptions): ExportStore {
  return {
    async get(objectKey) {
      try {
        const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: objectKey }));
        return (await res.Body?.transformToByteArray()) ?? null;
      } catch (err) {
        if (err instanceof NoSuchKey) return null;
        throw err;
      }
    },
    async put(objectKey, body) {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: objectKey,
          Body: body,
          ContentType: 'application/octet-stream',
          ServerSideEncryption: 'aws:kms',
          ChecksumAlgorithm: 'SHA256',
        }),
      );
    },
    async delete(objectKey) {
      // Defence in depth next to the IAM scope: this store never deletes a user's documents.
      if (!isExportObjectKey(objectKey))
        throw new Error('export store may only delete export objects');
      // S3 DeleteObject succeeds for a missing key, so a retried delete is harmless.
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: objectKey }));
    },
  };
}
