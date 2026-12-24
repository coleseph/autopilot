/**
 * The wire format of the web's signed client assertion (T-802 design A1). Pure, so the web (which signs)
 * and the API (which verifies) agree on one definition; each side computes the HMAC itself with
 * node:crypto, over exactly `clientAssertionInput(<the b64url payload as sent>)`.
 *
 * Header `X-AP-Client: v1.<b64url(json)>.<b64url(mac)>`. The MAC covers the payload text as transmitted,
 * so nothing is re-serialised before it is checked.
 */
import { z } from 'zod';

export const CLIENT_ASSERTION_HEADER = 'x-ap-client';
export const CLIENT_ASSERTION_MAX_HEADER_BYTES = 2048;
export const CLIENT_ASSERTION_MAX_AGE_SECONDS = 30;
export const CLIENT_ASSERTION_MAX_UA_BYTES = 512;

/** What the HMAC is computed over: the context line, then the payload text. */
export const clientAssertionInput = (payloadB64: string): string =>
  `autopilot/client-assertion/v1\n${payloadB64}`;

/** `ip` is already normalised by the web (null when there is no usable address); `p` has no query string. */
export const ClientAssertionPayload = z.object({
  kid: z.number().int().min(0).max(9999),
  ip: z.string().max(45).nullable(),
  ua: z.string().max(CLIENT_ASSERTION_MAX_UA_BYTES),
  ts: z.number().int(),
  m: z.string().min(1).max(10),
  p: z.string().min(1).max(512),
});
export type ClientAssertionPayload = z.infer<typeof ClientAssertionPayload>;

/** `v1.<payload>.<mac>`, both parts base64url without padding. */
export const CLIENT_ASSERTION_FORMAT = /^v1\.([A-Za-z0-9_-]{1,1400})\.([A-Za-z0-9_-]{43})$/u;

/** Why the API ignored an assertion; the metric dimension and the only thing logged about one. */
export const CLIENT_ASSERTION_REJECT_REASONS = [
  'no_keys',
  'duplicate',
  'oversized',
  'format',
  'payload',
  'unknown_kid',
  'bad_mac',
  'stale',
  'wrong_route',
] as const;
export type ClientAssertionRejectReason = (typeof CLIENT_ASSERTION_REJECT_REASONS)[number];
