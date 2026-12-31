/**
 * S3 adapter for account deletion's object step (T-210 design 3.2 step 3, T-701 part 1b). For each
 * user prefix it lists every version and delete marker in each configured bucket and deletes them
 * by version id, so nothing of the user survives in a versioned bucket's history.
 *
 * Prefix-scoped: a prefix must be one of the user object prefixes with a concrete user id, so a bug
 * upstream cannot turn this into a bucket-wide delete. The privacy role's S3 statements are scoped to
 * the same prefixes (infra `AccountDeletionObjects`).
 */
import {
  DeleteObjectsCommand,
  ListObjectVersionsCommand,
  type ObjectIdentifier,
  type S3Client,
} from '@aws-sdk/client-s3';
import type { ObjectEraser } from './deletion.js';

export interface S3ObjectEraserOptions {
  readonly client: Pick<S3Client, 'send'>;
  /** Every bucket that can hold user objects (documents, quarantine, traces). */
  readonly buckets: readonly string[];
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** The shapes of USER_OBJECT_PREFIXES with a user id filled in. */
const USER_PREFIX = new RegExp(
  `^(users|review/users|exports|exports-tmp|traces|audio)/${UUID}/$`,
  'u',
);

/** S3 DeleteObjects takes at most 1000 keys per call. */
const BATCH = 1000;

/** Whether `prefix` is one of the user object prefixes with a concrete user id. */
export const isUserObjectPrefix = (prefix: string): boolean => USER_PREFIX.test(prefix);

export class UnsafePrefixError extends Error {
  constructor() {
    super('object prefix is not a user object prefix');
    this.name = 'UnsafePrefixError';
  }
}

async function eraseIn(
  client: Pick<S3Client, 'send'>,
  bucket: string,
  prefix: string,
): Promise<number> {
  let deleted = 0;
  let keyMarker: string | undefined;
  let versionMarker: string | undefined;
  do {
    const page = await client.send(
      new ListObjectVersionsCommand({
        Bucket: bucket,
        Prefix: prefix,
        KeyMarker: keyMarker,
        VersionIdMarker: versionMarker,
        MaxKeys: BATCH,
      }),
    );
    const ref = (v: {
      Key?: string | undefined;
      VersionId?: string | undefined;
    }): ObjectIdentifier => ({
      Key: v.Key ?? '',
      ...(v.VersionId ? { VersionId: v.VersionId } : {}),
    });
    const mine = (v: { Key?: string | undefined }) => v.Key?.startsWith(prefix) === true;
    const versions = (page.Versions ?? []).filter(mine).map(ref);
    const ids = [...versions, ...(page.DeleteMarkers ?? []).filter(mine).map(ref)];
    for (let i = 0; i < ids.length; i += BATCH) {
      const res = await client.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: { Objects: ids.slice(i, i + BATCH), Quiet: true },
        }),
      );
      // Quiet mode reports failures only; any failure fails the step and the workflow retries it.
      if ((res.Errors ?? []).length > 0) throw new Error('S3 refused part of an erase');
    }
    deleted += versions.length;
    keyMarker = page.IsTruncated === true ? page.NextKeyMarker : undefined;
    versionMarker = page.IsTruncated === true ? page.NextVersionIdMarker : undefined;
  } while (keyMarker !== undefined);
  return deleted;
}

/** One visitor's files, or every visitor's (the restore step only). */
export interface GuestFiles {
  /** Deletes every version of everything this visitor uploaded. */
  readonly erase: (guestId: string) => Promise<number>;
  readonly eraseAll: () => Promise<number>;
}

const GUEST_PREFIX = 'guests/';
const GUEST_ID = new RegExp(`^${UUID}$`, 'u');

/** T-863 D4: visitors' files live under `guests/<guest id>/` in the same buckets as users' files. */
export function createS3GuestFiles({ client, buckets }: S3ObjectEraserOptions): GuestFiles {
  const eraseEverywhere = async (prefix: string) => {
    let total = 0;
    for (const bucket of buckets) total += await eraseIn(client, bucket, prefix);
    return total;
  };
  return {
    erase: async (guestId) => {
      if (!GUEST_ID.test(guestId)) throw new UnsafePrefixError();
      return eraseEverywhere(`${GUEST_PREFIX}${guestId}/`);
    },
    eraseAll: () => eraseEverywhere(GUEST_PREFIX),
  };
}

export function createS3ObjectEraser({ client, buckets }: S3ObjectEraserOptions): ObjectEraser {
  return {
    async deleteByPrefix(prefix) {
      if (!isUserObjectPrefix(prefix)) throw new UnsafePrefixError();
      let total = 0;
      for (const bucket of buckets) total += await eraseIn(client, bucket, prefix);
      return total;
    },
  };
}
