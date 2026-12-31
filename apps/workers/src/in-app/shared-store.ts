/**
 * Where the encrypted files of a shared application are written (T-969 D8): the documents bucket, under
 * `shared/<organisation>/<copy>/`. `sharedWriter` refuses any other key, and this never replaces an object:
 * every attempt has a copy id of its own.
 */
import { PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { sharedWriter, type SharedObjectWriter } from '@autopilot/sending';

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
