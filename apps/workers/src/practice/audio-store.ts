/**
 * Deletes practice audio from the two T-109 buckets (design section 3). The workers role may
 * delete only under `users/<uuid>/audio/` (infra), and this store refuses any other key too, so a
 * bug here cannot remove a document. S3 DeleteObject succeeds for a missing key, so a retry after
 * a partial failure is harmless.
 */
import { DeleteObjectCommand, type S3Client } from '@aws-sdk/client-s3';

export interface AudioStore {
  /** Deletes the object in both buckets (quarantine and clean). */
  deleteEverywhere(objectKey: string): Promise<void>;
}

const AUDIO_KEY =
  /^users\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/audio\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export interface S3AudioStoreOptions {
  readonly client: Pick<S3Client, 'send'>;
  readonly quarantineBucket: string;
  readonly cleanBucket: string;
}

export function createS3AudioStore(opts: S3AudioStoreOptions): AudioStore {
  return {
    async deleteEverywhere(objectKey) {
      if (!AUDIO_KEY.test(objectKey)) {
        throw new Error('audio store may only delete users/<uuid>/audio/<uuid> objects');
      }
      for (const Bucket of [opts.quarantineBucket, opts.cleanBucket]) {
        await opts.client.send(new DeleteObjectCommand({ Bucket, Key: objectKey }));
      }
    },
  };
}
