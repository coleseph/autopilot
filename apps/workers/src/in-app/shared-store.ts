/**
 * Where the encrypted files of a shared application are written (T-969 D8): the documents bucket, under
 * `shared/<organisation>/<copy>/`. The writer refuses any other key, and never replaces an object:
 * every attempt has a copy id of its own.
 */
import { PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import type { SharedObjectWriter } from '@autopilot/sending';

const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const SHARED_KEY = new RegExp(`^shared/${UUID}/${UUID}/${UUID}$`, 'u');

const guard = (key: string): string => {
  if (!SHARED_KEY.test(key)) throw new Error('the shared store writes shared copies only');
  return key;
};

/** The same guard around any put: the dev directory, and tests. */
export const sharedWriter = (
  put: (objectKey: string, sealed: Uint8Array) => Promise<void>,
): SharedObjectWriter => ({
  put: async (objectKey, sealed) => put(guard(objectKey), sealed),
});

export const createS3SharedWriter = (options: {
  readonly client: Pick<S3Client, 'send'>;
  readonly bucket: string;
}): SharedObjectWriter =>
  sharedWriter(async (objectKey, sealed) => {
    await options.client.send(
      new PutObjectCommand({
        Bucket: options.bucket,
        Key: objectKey,
        Body: sealed,
        ContentType: 'application/octet-stream',
        ServerSideEncryption: 'aws:kms',
        ChecksumAlgorithm: 'SHA256',
        IfNoneMatch: '*',
      }),
    );
  });
