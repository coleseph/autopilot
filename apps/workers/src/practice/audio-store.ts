/**
 * Deletes practice audio from the two T-109 buckets (design section 3). The workers role may
 * delete only under `users/<uuid>/audio/` (infra), and this store refuses any other key too, so a
 * bug here cannot remove a document. Each delete removes every version, and deleting a version
 * that is already gone succeeds, so a retry after a partial failure is harmless.
 */
import { DeleteObjectCommand, ListObjectVersionsCommand, type S3Client } from '@aws-sdk/client-s3';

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

interface VersionRef {
  readonly key: string;
  readonly versionId: string;
  readonly lastModified: Date | undefined;
}

/** Every version and delete marker under `prefix` (both buckets are versioned). */
export async function listVersions(
  client: Pick<S3Client, 'send'>,
  Bucket: string,
  Prefix: string,
): Promise<VersionRef[]> {
  const out: VersionRef[] = [];
  let KeyMarker: string | undefined;
  let VersionIdMarker: string | undefined;
  do {
    const page = await client.send(
      new ListObjectVersionsCommand({ Bucket, Prefix, KeyMarker, VersionIdMarker }),
    );
    for (const v of [...(page.Versions ?? []), ...(page.DeleteMarkers ?? [])]) {
      if (v.Key !== undefined && v.VersionId !== undefined)
        out.push({ key: v.Key, versionId: v.VersionId, lastModified: v.LastModified });
    }
    const more = page.IsTruncated === true;
    KeyMarker = more ? page.NextKeyMarker : undefined;
    VersionIdMarker = more ? page.NextVersionIdMarker : undefined;
  } while (KeyMarker !== undefined);
  return out;
}

/**
 * Deletes are permanent: every version and delete marker of the key goes (s3:DeleteObjectVersion),
 * so no audio bytes linger as a noncurrent version until lifecycle catches up (CO-14, 24 h).
 */
export function createS3AudioStore(opts: S3AudioStoreOptions): AudioStore {
  const purge = async (Bucket: string, refs: readonly VersionRef[]): Promise<void> => {
    for (const r of refs)
      await opts.client.send(
        new DeleteObjectCommand({ Bucket, Key: r.key, VersionId: r.versionId }),
      );
  };
  return {
    async deleteEverywhere(objectKey) {
      if (!AUDIO_KEY.test(objectKey)) {
        throw new Error('audio store may only delete users/<uuid>/audio/<uuid> objects');
      }
      for (const Bucket of [opts.quarantineBucket, opts.cleanBucket]) {
        const versions = await listVersions(opts.client, Bucket, objectKey);
        await purge(
          Bucket,
          versions.filter((v) => v.key === objectKey),
        );
      }
    },
    async deleteSttOlderThan(cutoff) {
      const old = (await listVersions(opts.client, opts.cleanBucket, 'stt/')).filter(
        (v) => STT_KEY.test(v.key) && v.lastModified !== undefined && v.lastModified < cutoff,
      );
      await purge(opts.cleanBucket, old);
      return new Set(old.map((v) => v.key)).size;
    },
  };
}
