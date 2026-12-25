import type { GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';
import { describe, expect, it, vi } from 'vitest';
import type { PushTarget } from './senders.js';
import {
  lazyPushTransport,
  loadVapid,
  VapidUnavailableError,
  type SecretsClientLike,
} from './vapid.js';

// Unpadded base64url filler of the right length, so no key-shaped literal sits in the repository.
const filler = (n: number): string =>
  btoa(String.fromCharCode(...new Uint8Array(n).fill(3)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
const GOOD = {
  subject: 'mailto:ops@mail.example.com',
  publicKey: filler(65),
  privateKey: filler(32),
};
const client = (secret: string | undefined | Error): SecretsClientLike & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    send: (command: GetSecretValueCommand) => {
      calls.push(String(command.input.SecretId));
      return secret instanceof Error
        ? Promise.reject(secret)
        : Promise.resolve({ SecretString: secret });
    },
  };
};
const TARGET: PushTarget = {
  provider: 'webpush' as const,
  endpoint: 'https://fcm.googleapis.com/fcm/send/x',
  p256dh: 'a',
  authSecret: 'b',
};
const OPTIONS = { ttlSeconds: 1, urgency: 'normal', timeoutMs: 1 } as const;

describe('loadVapid', () => {
  it('reads the key pair from the named secret', async () => {
    const c = client(JSON.stringify(GOOD));
    expect(await loadVapid(c, 'autopilot/staging/notify-vapid')).toEqual(GOOD);
    expect(c.calls).toEqual(['autopilot/staging/notify-vapid']);
  });

  it.each([
    ['empty', ''],
    ['undefined', undefined],
    ['not JSON', 'nope'],
    ['a missing field', JSON.stringify({ subject: GOOD.subject, publicKey: GOOD.publicKey })],
    ['a bad subject', JSON.stringify({ ...GOOD, subject: 'ops' })],
    ['a short private key', JSON.stringify({ ...GOOD, privateKey: 'abc' })],
    ['an extra field', JSON.stringify({ ...GOOD, extra: 1 })],
  ])('refuses %s without echoing the secret', async (_n, value) => {
    const error = await loadVapid(client(value), 'id').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(VapidUnavailableError);
    expect((error as Error).message).not.toContain(GOOD.privateKey);
  });

  it('turns a read failure into the same value-free error', async () => {
    await expect(loadVapid(client(new Error('AccessDenied arn:secret')), 'id')).rejects.toThrow(
      /could not be read$/,
    );
  });
});

describe('lazyPushTransport', () => {
  it('does not load until the first push, and loads once', async () => {
    const load = vi.fn(() => Promise.resolve(GOOD));
    const send = vi.fn(() => Promise.resolve());
    const transport = lazyPushTransport(load, () => send);
    expect(load).not.toHaveBeenCalled();
    await transport(TARGET, '{}', OPTIONS);
    await transport(TARGET, '{}', OPTIONS);
    expect(load).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('retries the load after a failure, and keeps other send errors', async () => {
    let calls = 0;
    const load = () =>
      ++calls === 1 ? Promise.reject(new VapidUnavailableError('x')) : Promise.resolve(GOOD);
    const boom = new Error('push service 500');
    const send = vi.fn().mockRejectedValueOnce(boom).mockResolvedValue(undefined);
    const transport = lazyPushTransport(load, () => send);
    await expect(transport(TARGET, '{}', OPTIONS)).rejects.toBeInstanceOf(VapidUnavailableError);
    await expect(transport(TARGET, '{}', OPTIONS)).rejects.toBe(boom);
    await transport(TARGET, '{}', OPTIONS);
    expect(calls).toBe(2); // loaded again after the failure, then kept
  });
});
