/**
 * APNs sender (T-934 D5, section 3). HTTP/2 with token auth: an ES256 provider JWT from the team's
 * `.p8` key, cached for 40 minutes (Apple refuses one older than 60 and throttles one refreshed more
 * often than every 20). The host is one of two constants chosen by the target's environment, the
 * path is built from a device token that passed a shape check, and nothing here logs a token or a
 * path. The key never leaves this module: callers hand over the PEM text and get a sender.
 */
import { sign } from 'node:crypto';
import { apnsPayload, ApnsPayload } from './native-payload.js';
import {
  SenderUnavailableError,
  type PushMessage,
  type PushResult,
  type PushSender,
  type PushTarget,
} from './senders.js';

export const APNS_HOSTS = {
  production: 'api.push.apple.com',
  sandbox: 'api.sandbox.push.apple.com',
} as const;

export interface ApnsRequest {
  readonly host: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly timeoutMs: number;
}
export interface ApnsResponse {
  readonly status: number;
  /** Apple's `reason` enum string, when the answer has one. */
  readonly reason?: string;
}
/** One request to Apple; replaceable, so CI never reaches Apple. */
export type ApnsTransport = (request: ApnsRequest) => Promise<ApnsResponse>;

export interface ApnsConfig {
  readonly transport: ApnsTransport;
  readonly teamId: string;
  readonly keyId: string;
  readonly bundleId: string;
  /** The `.p8` private key, PEM text. */
  readonly privateKeyPem: string;
  readonly now?: () => number;
}

export const APNS_TIMEOUT_MS = 5000;
const EXPIRY_SECONDS = 24 * 60 * 60;
const JWT_TTL_MS = 40 * 60 * 1000;
const DEVICE_TOKEN = /^[0-9a-fA-F]{64,200}$/;
/** Reasons that mean this token is dead, not that this message is bad. */
const GONE_REASONS = new Set(['BadDeviceToken', 'DeviceTokenNotForTopic', 'Unregistered']);

const b64url = (v: string | Buffer): string => Buffer.from(v).toString('base64url');

export function createApnsSender(config: ApnsConfig): PushSender {
  const now = config.now ?? Date.now;
  let cached: { jwt: string; at: number } | undefined;

  const providerToken = (): string => {
    const t = now();
    if (cached !== undefined && t - cached.at < JWT_TTL_MS) return cached.jwt;
    const head = b64url(JSON.stringify({ alg: 'ES256', kid: config.keyId }));
    const claims = b64url(JSON.stringify({ iss: config.teamId, iat: Math.floor(t / 1000) }));
    const signature = sign('sha256', Buffer.from(`${head}.${claims}`), {
      key: config.privateKeyPem,
      dsaEncoding: 'ieee-p1363',
    });
    cached = { jwt: `${head}.${claims}.${b64url(signature)}`, at: t };
    return cached.jwt;
  };

  return {
    async send(target: PushTarget, message: PushMessage): Promise<PushResult> {
      if (target.provider !== 'apns') return 'rejected';
      // The token goes into the path, so it must look like a token and nothing else.
      if (!DEVICE_TOKEN.test(target.token)) return 'gone';
      if (message.kind === undefined) return 'rejected';
      let body: string;
      try {
        body = JSON.stringify(apnsPayload(message.kind, message.idempotencyKey));
      } catch {
        return 'rejected';
      }
      // Parse our own output once more, so a change to the builder cannot widen what is sent.
      ApnsPayload.parse(JSON.parse(body));
      const urgent = message.urgency === 'high';
      const response = await config.transport({
        host: target.apnsEnv === 'sandbox' ? APNS_HOSTS.sandbox : APNS_HOSTS.production,
        path: `/3/device/${target.token}`,
        headers: {
          authorization: `bearer ${providerToken()}`,
          'apns-topic': config.bundleId,
          'apns-push-type': 'alert',
          'apns-priority': urgent ? '10' : '5',
          'apns-expiration': String(Math.floor(now() / 1000) + EXPIRY_SECONDS),
          'apns-collapse-id': message.idempotencyKey,
          'content-type': 'application/json',
        },
        body,
        timeoutMs: APNS_TIMEOUT_MS,
      });
      return answer(response, () => {
        cached = undefined;
      });
    },
  };
}

function answer(response: ApnsResponse, dropProviderToken: () => void): PushResult {
  const { status, reason } = response;
  if (status === 200) return 'sent';
  if (status === 410 || (status === 400 && reason !== undefined && GONE_REASONS.has(reason)))
    return 'gone';
  if (status === 413) return 'rejected';
  if (status === 403 && (reason === 'ExpiredProviderToken' || reason === 'InvalidProviderToken')) {
    dropProviderToken();
    throw new SenderUnavailableError('APNs refused our provider token', 'apns_provider_token');
  }
  if (status === 400) return 'rejected';
  // 429, 5xx and anything else: the outbox retries. The reason is an Apple enum, never a token.
  throw new Error(
    `APNs answered ${String(status)}${reason === undefined ? '' : ` ${reason.slice(0, 40)}`}`,
  );
}
