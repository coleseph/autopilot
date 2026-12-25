/**
 * Object access for the scan workflow (T-716 design sections 3 and 4). Every read, copy and delete
 * names the S3 VersionId pinned at `complete`, so only the bytes that were scanned can be promoted
 * (closes the re-PUT race). Reads are ranged or streamed; nothing but a small, size-capped object
 * is ever held whole. Keys are checked against the upload key shape before any call, so a bug here
 * cannot touch another bucket path. A delete of a version that is already gone succeeds.
 */
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  NoSuchKey,
  NotFound,
  type S3Client,
} from '@aws-sdk/client-s3';
import { Readable } from 'node:stream';

export interface ScanStore {
  /** Size of one quarantine version; null when it no longer exists. */
  headVersion(key: string, versionId: string): Promise<{ sizeBytes: number } | null>;
  /** Bytes `start..end` (inclusive) of that version. */
  readRange(key: string, versionId: string, start: number, end: number): Promise<Uint8Array>;
  /** The whole version as a stream of chunks. */
  stream(key: string, versionId: string): AsyncIterable<Uint8Array>;
  /** Server-side copy of the pinned version to the documents bucket, with the purpose tags. */
  copyToClean(
    key: string,
    versionId: string,
    tags: Readonly<Record<string, string>>,
  ): Promise<void>;
  /** Server-side copy of the pinned version to `review/<key>` in the quarantine bucket. */
  copyToReview(key: string, versionId: string): Promise<void>;
  /** Deletes that one quarantine version. */
  deleteVersion(key: string, versionId: string): Promise<void>;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const UPLOAD_KEY = new RegExp(`^users/${UUID}/(resume|writing_sample|audio)/${UUID}$`, 'u');
const guard = (key: string): string => {
  if (!UPLOAD_KEY.test(key)) throw new Error('scan store may only touch upload objects');
  return key;
};
const tagging = (tags: Readonly<Record<string, string>>): string =>
  Object.entries(tags)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
const missing = (err: unknown): boolean =>
  err instanceof NoSuchKey ||
  err instanceof NotFound ||
  (err instanceof Error && err.name === 'NoSuchVersion');

const encryptionOf = (kmsKeyId: string | undefined) => ({
  ServerSideEncryption: 'aws:kms' as const,
  ...(kmsKeyId === undefined ? {} : { SSEKMSKeyId: kmsKeyId }),
});

/** The `CopySource` of one object version: bucket and key path, each part escaped. */
const sourceOf = (bucket: string, key: string, versionId: string) =>
  `${bucket}/${key.split('/').map(encodeURIComponent).join('/')}?versionId=${encodeURIComponent(versionId)}`;

async function objectBody(
  client: Pick<S3Client, 'send'>,
  bucket: string,
  key: string,
  versionId: string,
  range?: string,
): Promise<Readable> {
  const res = await client.send(
    new GetObjectCommand({
      Bucket: bucket,
      Key: guard(key),
      VersionId: versionId,
      ...(range === undefined ? {} : { Range: range }),
    }),
  );
  if (!(res.Body instanceof Readable)) throw new Error('the object store returned no body');
  return res.Body;
}

/** The size of one object version, or null when it is gone. */
async function headVersionOf(
  client: Pick<S3Client, 'send'>,
  bucket: string,
  key: string,
  versionId: string,
): Promise<{ sizeBytes: number } | null> {
  try {
    const res = await client.send(
      new HeadObjectCommand({ Bucket: bucket, Key: guard(key), VersionId: versionId }),
    );
    return { sizeBytes: res.ContentLength ?? 0 };
  } catch (err) {
    if (missing(err)) return null;
    throw err;
  }
}

export function createS3ScanStore(opts: {
  readonly client: Pick<S3Client, 'send'>;
  readonly quarantineBucket: string;
  readonly cleanBucket: string;
  /** The objects CMK; copies are written under it. */
  readonly kmsKeyId?: string;
}): ScanStore {
  const { client, quarantineBucket: q, cleanBucket: c } = opts;
  const encryption = encryptionOf(opts.kmsKeyId);
  const source = (key: string, versionId: string) => sourceOf(q, key, versionId);
  const bodyOf = (key: string, versionId: string, range?: string) =>
    objectBody(client, q, key, versionId, range);
  return {
    headVersion: (key, versionId) => headVersionOf(client, q, key, versionId),
    async readRange(key, versionId, start, end) {
      const body = await bodyOf(key, versionId, `bytes=${start}-${end}`);
      const parts: Buffer[] = [];
      for await (const chunk of body) parts.push(Buffer.from(chunk as Uint8Array));
      return Buffer.concat(parts);
    },
    async *stream(key, versionId) {
      const body = await bodyOf(key, versionId);
      for await (const chunk of body) yield chunk as Uint8Array;
    },
    async copyToClean(key, versionId, tags) {
      const hasTags = Object.keys(tags).length > 0;
      await client.send(
        new CopyObjectCommand({
          Bucket: c,
          Key: guard(key),
          CopySource: source(key, versionId),
          ...encryption,
          // Replace the tags, so the purpose tags (e.g. the 24 h audio retention) are exact.
          TaggingDirective: 'REPLACE',
          ...(hasTags ? { Tagging: tagging(tags) } : {}),
        }),
      );
    },
    async copyToReview(key, versionId) {
      await client.send(
        new CopyObjectCommand({
          Bucket: q,
          Key: `review/${guard(key)}`,
          CopySource: source(key, versionId),
          ...encryption,
        }),
      );
    },
    async deleteVersion(key, versionId) {
      await client.send(
        new DeleteObjectCommand({ Bucket: q, Key: guard(key), VersionId: versionId }),
      );
    },
  };
}
