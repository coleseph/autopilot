/**
 * The web push key pair (T-717 section 4). It lives in one Secrets Manager secret
 * (`autopilot/<env>/notify-vapid`, JSON `{subject, publicKey, privateKey}`) that only the workers
 * task role may read. It is read on the first push, not at boot, so a process with no push to send
 * never asks for it and a missing or bad secret fails the push (which retries), not the process.
 * Errors name the problem, never a value.
 */
import { GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';
import { z } from 'zod';
import type { PushTransport, VapidConfig } from './push.js';
import { webPushTransport } from './push.js';

/** The slice of the Secrets Manager client this needs, so tests pass a fake. */
export interface SecretsClientLike {
  send(command: GetSecretValueCommand): Promise<{ SecretString?: string | undefined }>;
}

const Vapid = z
  .object({
    subject: z.string().regex(/^(mailto:[^\s@]+@[^\s@]+|https:\/\/[^\s]+)$/),
    // 65-byte uncompressed P-256 point and 32-byte scalar, unpadded base64url.
    publicKey: z.string().regex(/^[A-Za-z0-9_-]{87}$/),
    privateKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  })
  .strict();

export class VapidUnavailableError extends Error {
  constructor(reason: string) {
    super(`VAPID key pair unavailable: ${reason}`);
    this.name = 'VapidUnavailableError';
  }
}

export async function loadVapid(client: SecretsClientLike, secretId: string): Promise<VapidConfig> {
  let raw: string | undefined;
  try {
    raw = (await client.send(new GetSecretValueCommand({ SecretId: secretId }))).SecretString;
  } catch {
    throw new VapidUnavailableError('the secret could not be read');
  }
  if (raw === undefined || raw === '') throw new VapidUnavailableError('the secret is empty');
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new VapidUnavailableError('the secret is not JSON');
  }
  const parsed = Vapid.safeParse(json);
  if (!parsed.success)
    throw new VapidUnavailableError('the secret is not {subject, publicKey, privateKey}');
  return parsed.data;
}

/**
 * A transport that loads the key pair on first use and keeps it. A failed load is not kept, so the
 * next push tries again (the secret may be set after boot).
 */
export function lazyPushTransport(
  load: () => Promise<VapidConfig>,
  make: (vapid: VapidConfig) => PushTransport = webPushTransport,
): PushTransport {
  let ready: Promise<PushTransport> | undefined;
  return async (target, payload, options) => {
    ready ??= load().then(make);
    try {
      await (
        await ready
      )(target, payload, options);
    } catch (error) {
      if (error instanceof VapidUnavailableError) ready = undefined;
      throw error;
    }
  };
}
