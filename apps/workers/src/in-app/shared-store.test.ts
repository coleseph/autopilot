import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { sharedWriter } from '@autopilot/sending';
import { createS3SharedWriter } from './shared-store.js';

const key = (): string => `shared/${randomUUID()}/${randomUUID()}/${randomUUID()}`;

describe('T-969 D8: the store of the copies employers receive', () => {
  it('writes one encrypted object under its copy, and never over another', async () => {
    const send = vi.fn<(command: { input: unknown }) => Promise<object>>(() => Promise.resolve({}));
    const k = key();
    await createS3SharedWriter({ client: { send } as never, bucket: 'documents' }).put(
      k,
      Uint8Array.of(1, 2),
    );
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0].input).toEqual({
      Bucket: 'documents',
      Key: k,
      Body: Uint8Array.of(1, 2),
      ContentType: 'application/octet-stream',
      ServerSideEncryption: 'aws:kms',
      ChecksumAlgorithm: 'SHA256',
      IfNoneMatch: '*',
    });
  });

  it('refuses every key that is not a file of a shared copy', async () => {
    const put = vi.fn(() => Promise.resolve());
    const good = key();
    for (const bad of [
      good.replace('shared/', 'exports/'),
      `x/${good}`,
      `${good}/more`,
      good.split('/').slice(0, 3).join('/'),
      `shared/../${good}`,
      good.toUpperCase(),
      '',
    ])
      await expect(sharedWriter(put).put(bad, Uint8Array.of(1)), bad).rejects.toThrow(
        'the shared store writes shared copies only',
      );
    expect(put).not.toHaveBeenCalled();
  });
});
