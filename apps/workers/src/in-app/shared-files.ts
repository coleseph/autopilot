/**
 * The stored files of the copies employers receive, for their daily sweep (T-969 part 3c). It walks
 * every version below `shared/` in the documents bucket and deletes those that are old enough and that
 * the caller says no copy names. Nothing outside that prefix is ever listed or deleted.
 */
import {
  DeleteObjectsCommand,
  ListObjectVersionsCommand,
  type ListObjectVersionsCommandOutput,
  type S3Client,
} from '@aws-sdk/client-s3';

const PREFIX = 'shared/';
/** S3 lists and deletes at most 1000 at a time, and so does the question to the database. */
const PAGE = 1000;

export interface SharedFiles {
  /**
   * Deletes every version that was written before `before` and whose key is in the answer of
   * `unreferenced`. Returns how many. Throws when storage refuses a delete.
   */
  erase(
    unreferenced: (keys: readonly string[]) => Promise<ReadonlySet<string>>,
    before: Date,
  ): Promise<number>;
}

interface Version {
  readonly Key: string;
  readonly VersionId?: string;
}

/** The versions and delete markers of one page that are old enough. One without a date is left alone. */
function oldOnes(page: ListObjectVersionsCommandOutput, before: Date): Version[] {
  return [...(page.Versions ?? []), ...(page.DeleteMarkers ?? [])].flatMap((v) =>
    v.Key?.startsWith(PREFIX) === true && v.LastModified !== undefined && v.LastModified < before
      ? [{ Key: v.Key, ...(v.VersionId === undefined ? {} : { VersionId: v.VersionId }) }]
      : [],
  );
}

export const createS3SharedFiles = (options: {
  readonly client: Pick<S3Client, 'send'>;
  readonly bucket: string;
}): SharedFiles => ({
  async erase(unreferenced, before) {
    const { client, bucket: Bucket } = options;
    let erased = 0;
    let next: { KeyMarker?: string; VersionIdMarker?: string } | undefined = {};
    while (next !== undefined) {
      const page: ListObjectVersionsCommandOutput = await client.send(
        new ListObjectVersionsCommand({ Bucket, Prefix: PREFIX, MaxKeys: PAGE, ...next }),
      );
      const old = oldOnes(page, before);
      const gone =
        old.length === 0 ? new Set() : await unreferenced([...new Set(old.map((v) => v.Key))]);
      const Objects = old.filter((v) => gone.has(v.Key));
      if (Objects.length > 0) {
        const res = await client.send(
          new DeleteObjectsCommand({ Bucket, Delete: { Objects, Quiet: true } }),
        );
        if ((res.Errors ?? []).length > 0) throw new Error('storage refused part of the sweep');
        erased += Objects.length;
      }
      next =
        page.IsTruncated === true
          ? {
              ...(page.NextKeyMarker === undefined ? {} : { KeyMarker: page.NextKeyMarker }),
              ...(page.NextVersionIdMarker === undefined
                ? {}
                : { VersionIdMarker: page.NextVersionIdMarker }),
            }
          : undefined;
    }
    return erased;
  },
});
