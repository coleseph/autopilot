/** Where received mail lies (T-1013 section 3.2). The task role reaches this one bucket and no other. */
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import type { JobMailShelf } from '@autopilot/inbox';

const isGone = (e: unknown): boolean => e instanceof Error && e.name === 'NoSuchKey';

export function s3JobMailStore(
  client: Pick<S3Client, 'send'>,
  bucket: string,
): JobMailShelf & { put(key: string, bytes: Uint8Array): Promise<void> } {
  return {
    /** Only the text versions of T-1016 (`text/`): the sorter never rewrites received mail. */
    async put(key, bytes) {
      if (!key.startsWith('text/')) throw new Error('only text versions are written');
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: bytes,
          ContentType: 'message/rfc822',
          ServerSideEncryption: 'aws:kms',
        }),
      );
    },
    async read(key) {
      try {
        const out = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        if (out.Body === undefined) throw new Error('job mail object without a body');
        return await out.Body.transformToByteArray();
      } catch (e) {
        if (isGone(e)) return null;
        throw e;
      }
    },
    async delete(key) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },
    async *list(prefix) {
      let from: string | undefined;
      do {
        const page = await client.send(
          new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: from }),
        );
        yield (page.Contents ?? []).flatMap((o) =>
          o.Key === undefined || o.LastModified === undefined
            ? []
            : [{ key: o.Key, writtenAt: o.LastModified, bytes: o.Size ?? 0 }],
        );
        from = page.NextContinuationToken;
      } while (from !== undefined);
    },
    async renew(key) {
      try {
        // Onto itself. S3 allows that only when something changes, so the metadata is written again.
        await client.send(
          new CopyObjectCommand({
            Bucket: bucket,
            Key: key,
            CopySource: `${bucket}/${key.split('/').map(encodeURIComponent).join('/')}`,
            MetadataDirective: 'REPLACE',
          }),
        );
      } catch (e) {
        if (!isGone(e)) throw e;
      }
    },
  };
}
