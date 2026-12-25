/**
 * Native push senders for the composition root (T-934 D7, D8). The APNs key pair lives in one
 * Secrets Manager secret (`autopilot/<env>/notify-apns`, JSON `{teamId, keyId, bundleId,
 * privateKey}`, readable by the workers role only) and is read on the first native push, as the
 * VAPID pair is. Outside staging and prod the senders run over fake transports; in staging and prod
 * only real transports exist, and a provider without its configuration is off, with a boot warning.
 */
import { GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';
import { generateKeyPairSync } from 'node:crypto';
import { z } from 'zod';
import { createApnsSender, type ApnsConfig } from './apns.js';
import { createFcmSender } from './fcm.js';
import {
  createGoogleAccessTokens,
  fetchGoogleTransport,
  type AwsCredentials,
} from './google-federation.js';
import { fakeApnsTransport, fakeFcmTransport } from './fake-native.js';
import { fetchFcmTransport, http2ApnsTransport } from './native-transport.js';
import { SenderUnavailableError, type PushSender } from './senders.js';
import type { SecretsClientLike } from './vapid.js';

const ApnsSecret = z
  .object({
    teamId: z.string().regex(/^[A-Z0-9]{10}$/),
    keyId: z.string().regex(/^[A-Z0-9]{10}$/),
    bundleId: z.string().regex(/^[A-Za-z0-9.-]{3,155}$/),
    privateKey: z
      .string()
      .regex(/^-----BEGIN PRIVATE KEY-----[A-Za-z0-9+/=\s]+-----END PRIVATE KEY-----\s*$/),
  })
  .strict();

export async function loadApnsSecret(
  client: SecretsClientLike,
  secretId: string,
): Promise<Omit<ApnsConfig, 'transport' | 'now'>> {
  let raw: string | undefined;
  try {
    raw = (await client.send(new GetSecretValueCommand({ SecretId: secretId }))).SecretString;
  } catch {
    throw new SenderUnavailableError('the APNs secret could not be read', 'apns_secret');
  }
  let json: unknown;
  try {
    json = JSON.parse(raw ?? '');
  } catch {
    throw new SenderUnavailableError('the APNs secret is not JSON', 'apns_secret');
  }
  const parsed = ApnsSecret.safeParse(json);
  if (!parsed.success)
    throw new SenderUnavailableError(
      'the APNs secret is not {teamId, keyId, bundleId, privateKey}',
      'apns_secret',
    );
  const { teamId, keyId, bundleId, privateKey } = parsed.data;
  return { teamId, keyId, bundleId, privateKeyPem: privateKey };
}

/** Loads the secret on the first send and keeps it; a failed load is not kept, so the next send retries. */
export function lazyApnsSender(
  load: () => Promise<Omit<ApnsConfig, 'transport' | 'now'>>,
  transport: ApnsConfig['transport'],
): PushSender {
  let ready: Promise<PushSender> | undefined;
  return {
    send: async (target, message) => {
      ready ??= load().then((c) => createApnsSender({ ...c, transport }));
      try {
        return await (await ready).send(target, message);
      } catch (error) {
        if (error instanceof SenderUnavailableError) ready = undefined;
        throw error;
      }
    },
  };
}

export interface NativeSenders {
  readonly apns?: PushSender;
  readonly fcm?: PushSender;
  /** Closes the HTTP/2 session on `gracefulStop`. */
  readonly close: () => void;
}

export interface NativeSenderOptions {
  /** Staging and prod: real transports only. Anything else: fakes only. */
  readonly deployed: boolean;
  readonly secrets: SecretsClientLike;
  /** `NOTIFY_APNS_SECRET_ID`; absent leaves APNs off in a deployed environment. */
  readonly apnsSecretId: string | undefined;
  /** FCM through Google federation; any part missing leaves FCM off in a deployed environment. */
  readonly fcm?: {
    readonly projectId: string | undefined;
    readonly audience: string | undefined;
    readonly serviceAccount: string | undefined;
    readonly region: string;
    /** The task role's credentials (the AWS SDK provider chain). */
    readonly credentials: () => Promise<AwsCredentials>;
  };
  /** Called with the provider that is off. */
  readonly warn: (provider: 'apns' | 'fcm') => void;
}

export function createNativeSenders(options: NativeSenderOptions): NativeSenders {
  if (!options.deployed) {
    // A throwaway key: the fake transport never sends it anywhere.
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const apns = createApnsSender({
      transport: fakeApnsTransport().transport,
      teamId: 'TEAM000000',
      keyId: 'KEY0000000',
      bundleId: 'test.autopilot.app',
      privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    });
    const fcm = createFcmSender({
      transport: fakeFcmTransport().transport,
      projectId: 'autopilot-test',
      accessTokens: { get: () => Promise.resolve('fake-access-token'), drop: () => undefined },
    });
    return { apns, fcm, close: () => undefined };
  }
  let apns: PushSender | undefined;
  const http2 = http2ApnsTransport();
  if (options.apnsSecretId === undefined) {
    options.warn('apns');
  } else {
    const id = options.apnsSecretId;
    apns = lazyApnsSender(() => loadApnsSecret(options.secrets, id), http2.transport);
  }
  const f = options.fcm;
  let fcm: PushSender | undefined;
  if (f?.projectId === undefined || f.audience === undefined || f.serviceAccount === undefined) {
    options.warn('fcm');
  } else {
    fcm = createFcmSender({
      transport: fetchFcmTransport(),
      projectId: f.projectId,
      accessTokens: createGoogleAccessTokens({
        transport: fetchGoogleTransport(),
        credentials: f.credentials,
        region: f.region,
        audience: f.audience,
        serviceAccount: f.serviceAccount,
      }),
    });
  }
  return {
    ...(apns === undefined ? {} : { apns }),
    ...(fcm === undefined ? {} : { fcm }),
    close: http2.close,
  };
}
