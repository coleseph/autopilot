/**
 * Deletes practice audio from the two T-109 buckets (design section 3). The workers role may
 * delete only under `users/<uuid>/audio/` (infra), and this store refuses any other key too, so a
 * bug here cannot remove a document. S3 DeleteObject succeeds for a missing key, so a retry after
 * a partial failure is harmless.
 */
import { DeleteObjectCommand, ListObjectsV2Command, type S3Client } from '@aws-sdk/client-s3';

export interface AudioStore {
  /** Deletes the object in both buckets (quarantine and clean). */
  deleteEverywhere(objectKey: string): Promise<void>;
  /**
   * Deletes Transcribe output (`stt/<uuid>.json` in the clean bucket) last modified before
   * `cutoff`. The output has no files row and cannot be tagged, so this is how a leftover from a
   * crashed job is found. Returns the number deleted.
   */
  deleteSttOlderThan(cutoff: Date): Promise<number>;
}

const STT_KEY = /^stt\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/u;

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
    async deleteSttOlderThan(cutoff) {
      let deleted = 0;
      let token: string | undefined;
      do {
        const page = await opts.client.send(
          new ListObjectsV2Command({
            Bucket: opts.cleanBucket,
            Prefix: 'stt/',
            ContinuationToken: token,
          }),
        );
        for (const obj of page.Contents ?? []) {
          const key = obj.Key;
          if (key === undefined || !STT_KEY.test(key)) continue;
          if (obj.LastModified === undefined || obj.LastModified >= cutoff) continue;
          await opts.client.send(new DeleteObjectCommand({ Bucket: opts.cleanBucket, Key: key }));
          deleted += 1;
        }
        token = page.IsTruncated === true ? page.NextContinuationToken : undefined;
      } while (token !== undefined);
      return deleted;
    },
  };
}
