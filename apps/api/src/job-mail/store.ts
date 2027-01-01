/** Where the readable copies lie: the API's role may read them and nothing else (T-1015, Security's ruling). */
import { GetObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import type { CopyStore } from './service';

export function s3CopyStore(client: Pick<S3Client, 'send'>, bucket: string): CopyStore {
  return {
    async get(object) {
      try {
        const out = await client.send(new GetObjectCommand({ Bucket: bucket, Key: object }));
        if (out.Body === undefined) return null;
        return await out.Body.transformToByteArray();
      } catch (e) {
        // A copy the backstop already removed is gone, and that is no failure.
        if (e instanceof Error && e.name === 'NoSuchKey') return null;
        throw e;
      }
    },
  };
}
