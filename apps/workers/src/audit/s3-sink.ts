/**
 * The S3 write side of the audit export (CO-20): PUT only, SSE-KMS under the dedicated audit
 * export key, with a SHA-256 checksum so S3 rejects a corrupted upload. The workers role may do
 * nothing else on this bucket (no get, list or delete; infra pins it).
 */
import { PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import type { AuditSink } from './export.js';

export interface S3AuditSinkOptions {
  readonly client: Pick<S3Client, 'send'>;
  readonly bucket: string;
  readonly kmsKeyArn: string;
}

export function createS3AuditSink(o: S3AuditSinkOptions): AuditSink {
  return {
    async put(obj) {
      await o.client.send(
        new PutObjectCommand({
          Bucket: o.bucket,
          Key: obj.key,
          Body: obj.body,
          ContentType: 'application/gzip',
          ContentEncoding: 'identity',
          ServerSideEncryption: 'aws:kms',
          SSEKMSKeyId: o.kmsKeyArn,
          BucketKeyEnabled: true,
          ChecksumSHA256: obj.checksumSha256,
          Metadata: { 'chain-sha256': obj.chainSha256 },
        }),
      );
    },
  };
}
