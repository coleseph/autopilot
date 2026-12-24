import { S3Client } from '@aws-sdk/client-s3';
import { describe, expect, it } from 'vitest';
import { createS3Store } from './s3-store';

const client = () =>
  new S3Client({
    region: 'us-east-1',
    credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret' },
  });

describe('S3 store tagging (T-602)', () => {
  const store = createS3Store({
    client: client(),
    buckets: { quarantine: 'q-bucket', clean: 'c-bucket' },
  });
  const opts = { contentType: 'audio/webm', sizeBytes: 100, ttlSeconds: 300 };

  it('signs x-amz-tagging into the upload and returns the header the client must send', async () => {
    const put = await store.presignPut('quarantine', 'users/u/audio/f', {
      ...opts,
      tags: { retention: '24h' },
    });
    expect(put.headers['x-amz-tagging']).toBe('retention=24h');
    const signed = new URL(put.url).searchParams.get('X-Amz-SignedHeaders') ?? '';
    expect(signed.split(';')).toContain('x-amz-tagging');
    // Not hoisted to the query string, where a client could simply leave it out.
    expect(new URL(put.url).searchParams.has('x-amz-tagging')).toBe(false);
  });

  it('T-702: a download URL names the clean bucket on its own regional host, as an attachment', async () => {
    const url = new URL(
      await store.presignGet('clean', 'users/u/export/f', { filename: 'a b.zip', ttlSeconds: 300 }),
    );
    expect(url.protocol).toBe('https:');
    expect(url.host).toBe('c-bucket.s3.us-east-1.amazonaws.com');
    expect(url.pathname).toBe('/users/u/export/f');
    expect(url.searchParams.get('response-content-type')).toBe('application/octet-stream');
    expect(url.searchParams.get('response-content-disposition')).toMatch(/^attachment;/u);
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
  });

  it('T-702: a lifetime over the cap is refused', () => {
    expect(() => store.presignGet('clean', 'k', { filename: 'f', ttlSeconds: 86_400 })).toThrow(
      /lifetime/u,
    );
  });

  it('adds nothing without tags', async () => {
    const put = await store.presignPut('quarantine', 'users/u/resume/f', opts);
    expect(put.headers['x-amz-tagging']).toBeUndefined();
    const signed = new URL(put.url).searchParams.get('X-Amz-SignedHeaders') ?? '';
    expect(signed.split(';')).not.toContain('x-amz-tagging');
  });
});
