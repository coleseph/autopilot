/**
 * Gmail Pub/Sub push verification (T-504 S1, TM-INB-06). A push is accepted only with a Google-
 * signed OIDC token (RS256, pinned) whose issuer is Google, whose audience is our push endpoint,
 * and whose email is our push service account; the subscription must be ours too. The payload
 * carries only a mailbox address and a history id, and is mapped to a user by the stored address.
 */
import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import * as z from 'zod/v4';
import type { Fetch } from './google-http.js';

export interface PushConfig {
  /** Expected `aud`: the push endpoint URL configured on the subscription. */
  readonly audience: string;
  /** Expected `email`: the service account the subscription signs tokens as. */
  readonly serviceAccountEmail: string;
  /** Full subscription name, projects/<p>/subscriptions/<s>. */
  readonly subscription: string;
}

export interface JwksSource {
  key(kid: string): Promise<KeyObject | null>;
}

export class PushRejected extends Error {
  constructor(readonly reason: string) {
    super(`gmail push rejected: ${reason}`);
    this.name = 'PushRejected';
  }
}

const ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com']);
const SKEW_S = 30;

const Claims = z.object({
  iss: z.string(),
  aud: z.string(),
  email: z.string(),
  email_verified: z.boolean(),
  exp: z.number(),
  iat: z.number(),
});

const Envelope = z.object({
  message: z.object({ data: z.string().max(4_096), messageId: z.string().max(200) }),
  subscription: z.string().max(300),
});

const Notification = z.object({
  emailAddress: z.email().max(320),
  historyId: z.union([z.string().regex(/^[0-9]{1,20}$/), z.number().int().nonnegative()]),
});

function b64url(part: string): Buffer {
  return Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

/** Verifies `Authorization: Bearer <jwt>` and returns the decoded notification. */
export async function verifyPush(
  authorization: string | undefined,
  body: unknown,
  cfg: PushConfig,
  jwks: JwksSource,
  nowSeconds: number,
): Promise<{ emailAddress: string; historyId: string; messageId: string }> {
  const token = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(
    authorization ?? '',
  )?.[1];
  if (token === undefined) throw new PushRejected('missing_token');
  const [h = '', p = '', sig = ''] = token.split('.');
  let header: unknown;
  let payload: unknown;
  try {
    header = JSON.parse(b64url(h).toString('utf8'));
    payload = JSON.parse(b64url(p).toString('utf8'));
  } catch {
    throw new PushRejected('malformed_token');
  }
  const hdr = z.object({ alg: z.literal('RS256'), kid: z.string().max(200) }).safeParse(header);
  if (!hdr.success) throw new PushRejected('bad_alg');
  const key = await jwks.key(hdr.data.kid);
  if (key === null) throw new PushRejected('unknown_kid');
  if (!verify('RSA-SHA256', Buffer.from(`${h}.${p}`), key, b64url(sig)))
    throw new PushRejected('bad_signature');
  const claims = Claims.safeParse(payload);
  if (!claims.success) throw new PushRejected('bad_claims');
  const c = claims.data;
  if (!ISSUERS.has(c.iss)) throw new PushRejected('bad_issuer');
  if (c.aud !== cfg.audience) throw new PushRejected('bad_audience');
  if (c.email !== cfg.serviceAccountEmail || !c.email_verified) throw new PushRejected('bad_email');
  if (c.exp < nowSeconds - SKEW_S || c.iat > nowSeconds + SKEW_S) throw new PushRejected('expired');

  const env = Envelope.safeParse(body);
  if (!env.success) throw new PushRejected('bad_body');
  if (env.data.subscription !== cfg.subscription) throw new PushRejected('bad_subscription');
  let data: unknown;
  try {
    data = JSON.parse(b64url(env.data.message.data).toString('utf8'));
  } catch {
    throw new PushRejected('bad_data');
  }
  const n = Notification.safeParse(data);
  if (!n.success) throw new PushRejected('bad_data');
  return {
    emailAddress: n.data.emailAddress.toLowerCase(),
    historyId: String(n.data.historyId),
    messageId: env.data.message.messageId,
  };
}

const CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const Jwks = z.object({
  keys: z.array(z.object({ kid: z.string(), kty: z.literal('RSA'), n: z.string(), e: z.string() })),
});

/** Google's signing keys, cached for an hour and refetched on an unknown kid (rate-limited). */
export function createGoogleJwks(fetch: Fetch, now: () => number = Date.now): JwksSource {
  let keys = new Map<string, KeyObject>();
  let fetchedAt = 0;
  const load = async () => {
    const res = await fetch(CERTS_URL, { redirect: 'error' });
    if (!res.ok) throw new PushRejected('jwks_unavailable');
    const parsed = Jwks.parse(await res.json());
    keys = new Map(
      parsed.keys.map((k) => [
        k.kid,
        createPublicKey({ key: { kty: 'RSA', n: k.n, e: k.e }, format: 'jwk' }),
      ]),
    );
    fetchedAt = now();
  };
  return {
    async key(kid) {
      const stale = now() - fetchedAt > 3_600_000;
      const unknownAndAllowed = !keys.has(kid) && now() - fetchedAt > 60_000;
      if (stale || unknownAndAllowed) await load();
      return keys.get(kid) ?? null;
    },
  };
}
