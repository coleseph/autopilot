/**
 * Web push subscription contract (T-717 part 3, docs/design/T-717.md section 4 and 13).
 * A subscription endpoint is a URL the worker later POSTs to, so it is checked against a host
 * allow-list when it is stored and again on every send. Endpoints are S2: never log one in full.
 */
import { z } from 'zod';
import { strict } from './common';

/** Push services the app delivers to. A host matches exactly, or is a subdomain of a suffix entry. */
export const PUSH_EXACT_HOSTS: readonly string[] = [
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
];
export const PUSH_HOST_SUFFIXES: readonly string[] = ['.push.apple.com', '.notify.windows.com'];

/** At most this many subscriptions a user keeps; subscribing past it evicts the oldest. */
export const MAX_PUSH_SUBSCRIPTIONS = 5;

/**
 * The parsed endpoint when it is acceptable to POST to, else null. The rules: https only, no
 * userinfo, no explicit port, a host on the allow-list (which also rules out IP literals,
 * localhost and internal names), and a bounded length.
 */
export function parsePushEndpoint(raw: string): URL | null {
  if (raw.length === 0 || raw.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.username !== '' || url.password !== '' || url.port !== '') return null;
  const host = url.hostname.toLowerCase();
  const ok =
    PUSH_EXACT_HOSTS.includes(host) ||
    PUSH_HOST_SUFFIXES.some((s) => host.endsWith(s) && host.length > s.length);
  return ok ? url : null;
}

const B64URL = /^[A-Za-z0-9_-]+$/;

/** base64url without padding; `bytes` is the decoded length. */
function b64urlBytes(bytes: number) {
  const chars = Math.ceil((bytes * 4) / 3);
  return z.string().length(chars).regex(B64URL);
}

export const PushSubscribeBody = strict({
  endpoint: z
    .string()
    .max(2048)
    .refine((s) => parsePushEndpoint(s) !== null, {
      error: 'endpoint is not an accepted push service',
    }),
  keys: strict({
    /** The browser's P-256 public key: an uncompressed point, 65 bytes. */
    p256dh: b64urlBytes(65),
    /** The browser's 16-byte auth secret. */
    auth: b64urlBytes(16),
  }),
});
export type PushSubscribeInput = z.infer<typeof PushSubscribeBody>;

export const PushUnsubscribeBody = strict({
  endpoint: z.string().max(2048),
});

export const PushSubscribed = strict({ id: z.uuid() });
export const PushUnsubscribed = strict({ removed: z.boolean() });
