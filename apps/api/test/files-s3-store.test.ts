/**
 * T-602 / CO-14: practice audio carries `retention=24h` on the signed upload into quarantine and on
 * the clean copy, so both buckets' lifecycle rule backs up the sweeper. Other purposes are untagged.
 */
import { S3Client, type PutObjectCommand } from '@aws-sdk/client-s3';
import { describe, expect, it } from 'vitest';
import { createS3Store, retentionTaggingFor } from '../src/files/s3-store';

const USER = '0190f0b2-6c1e-7a51-9d6a-3a1f2b4c5d6e';
const FILE = '0190f0b2-6c1e-7a51-9d6a-3a1f2b4c5d6f';
const AUDIO = `users/${USER}/audio/${FILE}`;
const RESUME = `users/${USER}/resume/${FILE}`;

const client = (): S3Client =>
  new S3Client({
    region: 'us-east-1',
    credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'test-secret' },
  });

function store(sent: PutObjectCommand[] = []) {
  const c = client();
  const capture = { send: (cmd: PutObjectCommand) => (sent.push(cmd), Promise.resolve({})) };
  return createS3Store({
    client: Object.assign(c, capture),
    downloadClient: client(),
    buckets: { quarantine: 'q-bucket', clean: 'c-bucket' },
  });
}

describe('practice audio retention tag (CO-14)', () => {
  it('tags only users/<uuid>/audio/<uuid> keys', () => {
    expect(retentionTaggingFor(AUDIO)).toBe('retention=24h');
    expect(retentionTaggingFor(RESUME)).toBeUndefined();
    expect(retentionTaggingFor(`${AUDIO}/x`)).toBeUndefined();
  });

  it('signs the tag header on the audio upload, and returns it for the client to send', async () => {
    const up = await store().presignPut('quarantine', AUDIO, {
      contentType: 'audio/webm',
      sizeBytes: 10,
      ttlSeconds: 300,
    });
    expect(up.headers['x-amz-tagging']).toBe('retention=24h');
    const url = new URL(up.url);
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toContain('x-amz-tagging');
    expect(url.searchParams.has('x-amz-tagging')).toBe(false);
  });

  it('leaves other uploads untagged', async () => {
    const up = await store().presignPut('quarantine', RESUME, {
      contentType: 'application/pdf',
      sizeBytes: 10,
      ttlSeconds: 300,
    });
    expect(up.headers['x-amz-tagging']).toBeUndefined();
    expect(new URL(up.url).searchParams.get('X-Amz-SignedHeaders')).not.toContain('tagging');
  });

  it('tags the clean copy of audio and nothing else', async () => {
    const sent: PutObjectCommand[] = [];
    const s = store(sent);
    await s.put('clean', AUDIO, new Uint8Array([1]));
    await s.put('clean', RESUME, new Uint8Array([1]));
    expect(sent.map((c) => c.input.Tagging)).toEqual(['retention=24h', undefined]);
  });
});
