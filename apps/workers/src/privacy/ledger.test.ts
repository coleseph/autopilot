import {
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createS3DeletionLedger, ledgerKey } from './ledger.js';

/** Minimal in-memory S3: put, paged list (page size 1, to exercise continuation), get. */
function fakeS3() {
  const objects = new Map<string, string>();
  const puts: Record<string, unknown>[] = [];
  const send = (cmd: unknown): Promise<unknown> => {
    if (cmd instanceof PutObjectCommand) {
      puts.push({ ...cmd.input });
      objects.set(cmd.input.Key ?? '', cmd.input.Body as string);
      return Promise.resolve({});
    }
    if (cmd instanceof ListObjectsV2Command) {
      const keys = [...objects.keys()].filter((k) => k.startsWith(cmd.input.Prefix ?? '')).sort();
      const start =
        cmd.input.ContinuationToken === undefined ? 0 : Number(cmd.input.ContinuationToken);
      const more = start + 1 < keys.length;
      return Promise.resolve({
        Contents: keys.slice(start, start + 1).map((Key) => ({ Key })),
        IsTruncated: more,
        NextContinuationToken: more ? String(start + 1) : undefined,
      });
    }
    if (cmd instanceof GetObjectCommand) {
      const text = objects.get(cmd.input.Key ?? '');
      return Promise.resolve({ Body: { transformToString: () => Promise.resolve(text) } });
    }
    return Promise.reject(new Error('unexpected command'));
  };
  return { client: { send } as unknown as Pick<S3Client, 'send'>, objects, puts };
}

describe('S3 deletion ledger (T-210 3.5)', () => {
  const entry = () => ({
    userId: randomUUID(),
    requestId: randomUUID(),
    completedAt: new Date().toISOString(),
  });

  it('writes one KMS-encrypted, checksummed object per user and lists every page', async () => {
    const s3 = fakeS3();
    const ledger = createS3DeletionLedger({ client: s3.client, bucket: 'ledger' });
    const entries = [entry(), entry(), entry()];
    for (const e of entries) await ledger.record(e);
    expect(s3.puts[0]).toMatchObject({
      Bucket: 'ledger',
      Key: ledgerKey(entries[0]?.userId ?? ''),
      ServerSideEncryption: 'aws:kms',
      ChecksumAlgorithm: 'SHA256',
    });
    const listed = await ledger.list();
    expect(listed).toHaveLength(3);
    expect(listed).toEqual(expect.arrayContaining(entries));
  });

  it('holds ids and a time only, and refuses anything else', async () => {
    const s3 = fakeS3();
    const ledger = createS3DeletionLedger({ client: s3.client, bucket: 'ledger' });
    await expect(ledger.record({ ...entry(), email: 'a@example.test' } as never)).rejects.toThrow();
    await expect(ledger.record({ ...entry(), userId: '../x' })).rejects.toThrow();
    expect(s3.puts).toHaveLength(0);
  });

  it('fails the run on a malformed entry instead of skipping a deletion', async () => {
    const s3 = fakeS3();
    s3.objects.set(`deletion-ledger/${randomUUID()}.json`, '{"userId":"nope"}');
    const ledger = createS3DeletionLedger({ client: s3.client, bucket: 'ledger' });
    await expect(ledger.list()).rejects.toThrow();
  });
});
