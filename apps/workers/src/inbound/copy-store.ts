/**
 * Where the 7-day readable copies lie (T-1015 part 2, T-1013 section 5). The mail service seals a copy
 * under the key of its one message and writes it to a bucket of its own. It can make a key and write and
 * delete an object; it has no right to read one or to open a key (infra/src/constructs/job-mail-copies.ts).
 */
import { randomUUID } from 'node:crypto';
import { DeleteObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { MailCopyWriter, mailCopyRef, type KeyManagementService } from '@autopilot/crypto';
import type { CopyMaker } from '@autopilot/inbox';

export function s3CopyMaker(
  client: Pick<S3Client, 'send'>,
  bucket: string,
  kms: Pick<KeyManagementService, 'generateDataKey'>,
  keyId: string,
): CopyMaker {
  const writer = new MailCopyWriter(kms, keyId);
  return {
    async make({ userId, messageId, copy }) {
      const { key, wrapped } = await writer.create(userId, messageId);
      const sealed = key.encrypt(mailCopyRef(userId, messageId), JSON.stringify(copy));
      // A random name: it says nothing of the person or the message.
      const object = randomUUID();
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: object,
          Body: sealed,
          ContentType: 'application/octet-stream',
        }),
      );
      return { object, wrapped };
    },
    async discard(object) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: object }));
    },
  };
}
