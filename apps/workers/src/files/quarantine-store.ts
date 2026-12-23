/**
 * Removes an upload from the quarantine bucket, every version and delete marker (T-716 design
 * section 6). The workers role may delete only under `users/<uuid>/<purpose>/<uuid>` (infra), and
 * this store refuses any other key too, so a bug here cannot remove a clean document. Deleting a
 * version that is already gone succeeds, so a retry after a partial failure is harmless.
 */
import { DeleteObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { listVersions } from '../practice/audio-store.js';

export interface QuarantineStore {
  /** Deletes every version of the object. A key that is not an upload key throws. */
  deleteAllVersions(objectKey: string): Promise<void>;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const UPLOAD_KEY = new RegExp(`^users/${UUID}/(resume|writing_sample|audio)/${UUID}$`, 'u');

export function createS3QuarantineStore(opts: {
  readonly client: Pick<S3Client, 'send'>;
  readonly quarantineBucket: string;
}): QuarantineStore {
  return {
    async deleteAllVersions(objectKey) {
      if (!UPLOAD_KEY.test(objectKey)) {
        throw new Error('quarantine store may only delete users/<uuid>/<purpose>/<uuid> uploads');
      }
      const versions = (await listVersions(opts.client, opts.quarantineBucket, objectKey)).filter(
        (v) => v.key === objectKey,
      );
      for (const v of versions) {
        await opts.client.send(
          new DeleteObjectCommand({
            Bucket: opts.quarantineBucket,
            Key: v.key,
            VersionId: v.versionId,
          }),
        );
      }
    },
  };
}
