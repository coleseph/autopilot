/** Where received mail lies (T-1013 section 3.2). The task role reaches this one bucket and no other. */
import { DeleteObjectCommand, GetObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import type { JobMailStore } from '@autopilot/inbox';

export function s3JobMailStore(client: Pick<S3Client, 'send'>, bucket: string): JobMailStore {
  return {
    async read(key) {
      try {
        const out = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        if (out.Body === undefined) throw new Error('job mail object without a body');
        return await out.Body.transformToByteArray();
      } catch (e) {
        if (e instanceof Error && e.name === 'NoSuchKey') return null;
        throw e;
      }
    },
    async delete(key) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },
  };
}
