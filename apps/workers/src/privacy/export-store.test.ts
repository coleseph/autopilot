import {
  DeleteObjectCommand,
  GetObjectCommand,
  NoSuchKey,
  PutObjectCommand,
} from '@aws-sdk/client-s3';
import { describe, expect, it } from 'vitest';
import { createS3ExportStore } from './export-store.js';

function fakeClient(reply: (cmd: unknown) => unknown) {
  const sent: unknown[] = [];
  return {
    sent,
    client: {
      send: (cmd: unknown) => {
        sent.push(cmd);
        return Promise.resolve(reply(cmd));
      },
    } as never,
  };
}

describe('S3 export store (T-210)', () => {
  it('puts sealed archives with SSE-KMS and a checksum', async () => {
    const { sent, client } = fakeClient(() => ({}));
    await createS3ExportStore({ client, bucket: 'docs' }).put(
      'exports/u/e.zip.enc',
      new Uint8Array([1]),
    );
    const cmd = sent[0] as PutObjectCommand;
    expect(cmd).toBeInstanceOf(PutObjectCommand);
    expect(cmd.input).toMatchObject({
      Bucket: 'docs',
      Key: 'exports/u/e.zip.enc',
      ServerSideEncryption: 'aws:kms',
      ChecksumAlgorithm: 'SHA256',
    });
  });

  it('reads objects and answers null for a missing key', async () => {
    const body = { transformToByteArray: () => Promise.resolve(new Uint8Array([7])) };
    const ok = fakeClient(() => ({ Body: body }));
    expect(
      await createS3ExportStore({ client: ok.client, bucket: 'docs' }).get('resume/u/f'),
    ).toEqual(new Uint8Array([7]));
    expect(ok.sent[0]).toBeInstanceOf(GetObjectCommand);
    const missing = {
      send: () => Promise.reject(new NoSuchKey({ message: 'gone', $metadata: {} })),
    } as never;
    expect(await createS3ExportStore({ client: missing, bucket: 'docs' }).get('x')).toBeNull();
  });

  it('deletes only export objects', async () => {
    const { sent, client } = fakeClient(() => ({}));
    const store = createS3ExportStore({ client, bucket: 'docs' });
    await store.delete('exports/u/e.zip.enc');
    await store.delete('exports-tmp/u/e/n.zip');
    expect(sent.every((c) => c instanceof DeleteObjectCommand)).toBe(true);
    for (const key of ['resume/u/f', 'exportsX/u', '/exports/u', 'documents/exports/u'])
      await expect(store.delete(key)).rejects.toThrow('only delete export objects');
    expect(sent).toHaveLength(2);
  });
});
