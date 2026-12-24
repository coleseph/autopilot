/**
 * The one place that decides who the visitor is (T-802 design A3, A9). Everything else reads `req.client`:
 * the rate limit, the sign-in lockout, the audit prefix, the new-device label and the identity provider.
 * Nothing else may read `req.ip`, `request.ip` or `x-forwarded-for` (a guard test checks).
 *
 * Rule, in order:
 *  1. A valid `X-AP-Client` assertion from the web task wins: known kid, constant-time MAC, not older or
 *     newer than 30 s, and for this very method and path. Source `assertion`.
 *  2. A present but invalid assertion is ignored entirely and counted (reason only); it can only make the
 *     caller look like itself. Source `proxy`.
 *  3. Otherwise Fastify's `req.ip` under TRUST_PROXY_HOPS (the load balancer's last entry) and the
 *     request's own user agent. Source `proxy`.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  CLIENT_ASSERTION_FORMAT,
  CLIENT_ASSERTION_HEADER,
  CLIENT_ASSERTION_MAX_AGE_SECONDS,
  CLIENT_ASSERTION_MAX_HEADER_BYTES,
  CLIENT_ASSERTION_MAX_UA_BYTES,
  type ClientAssertionRejectReason,
  ClientAssertionPayload,
  clientAssertionInput,
  normalizeClientAddress,
} from '@autopilot/contracts';
import { defineCounter } from '@autopilot/observability';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { logSecurityEvent } from '../plugins/error-handler';

export interface ClientInfo {
  /** Normalised address, or null when there is none. */
  readonly ip: string | null;
  /** The visitor's user agent (asserted or the request's own), at most 512 bytes. */
  readonly ua: string;
  readonly source: 'assertion' | 'proxy';
}

export interface AssertionKey {
  readonly version: number;
  readonly key: Uint8Array;
}

declare module 'fastify' {
  interface FastifyRequest {
    client: ClientInfo;
  }
}

type RejectReason = ClientAssertionRejectReason;

export const clientAssertionRejected = defineCounter({
  name: 'api.client_assertion.rejected',
  description: 'Client assertions the API ignored, by reason (never the address or the header)',
  unit: '1',
  attributes: ['assertion_reason'],
});

/** At most 512 bytes, cut on a character boundary (a split character would leave a U+FFFD). */
const truncate = (s: string): string =>
  Buffer.from(s)
    .subarray(0, CLIENT_ASSERTION_MAX_UA_BYTES)
    .toString()
    .replace(/\uFFFD+$/u, '');

type Verdict = { ok: true; client: ClientInfo } | { ok: false; reason: RejectReason | 'absent' };

/** Pure: the verdict on one request's assertion header. */
export function verifyAssertion(
  header: string | string[] | undefined,
  keys: readonly AssertionKey[],
  req: { method: string; url: string },
  nowMs: number,
): Verdict {
  if (header === undefined) return { ok: false, reason: 'absent' };
  if (keys.length === 0) return { ok: false, reason: 'no_keys' };
  if (typeof header !== 'string') return { ok: false, reason: 'duplicate' };
  if (Buffer.byteLength(header) > CLIENT_ASSERTION_MAX_HEADER_BYTES)
    return { ok: false, reason: 'oversized' };
  const m = CLIENT_ASSERTION_FORMAT.exec(header);
  const [, payloadB64, macB64] = m ?? [];
  if (!payloadB64 || !macB64) return { ok: false, reason: 'format' };
  let parsed: ClientAssertionPayload;
  try {
    parsed = ClientAssertionPayload.parse(
      JSON.parse(Buffer.from(payloadB64, 'base64url').toString()),
    );
  } catch {
    return { ok: false, reason: 'payload' };
  }
  const key = keys.find((k) => k.version === parsed.kid);
  if (!key) return { ok: false, reason: 'unknown_kid' };
  const expected = createHmac('sha256', key.key).update(clientAssertionInput(payloadB64)).digest();
  const given = Buffer.from(macB64, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected))
    return { ok: false, reason: 'bad_mac' };
  if (Math.abs(nowMs / 1000 - parsed.ts) > CLIENT_ASSERTION_MAX_AGE_SECONDS)
    return { ok: false, reason: 'stale' };
  const path = req.url.split('?')[0] ?? '';
  if (parsed.m !== req.method || parsed.p !== path) return { ok: false, reason: 'wrong_route' };
  return {
    ok: true,
    client: { ip: normalizeClientAddress(parsed.ip), ua: truncate(parsed.ua), source: 'assertion' },
  };
}

/** What one request's identity is: the verified assertion when there is one, otherwise the proxy path. */
export function resolveClient(
  req: Pick<FastifyRequest, 'headers' | 'method' | 'url' | 'ip'>,
  keys: readonly AssertionKey[],
  nowMs: number,
  onReject: (reason: RejectReason) => void,
): ClientInfo {
  const verdict = verifyAssertion(req.headers[CLIENT_ASSERTION_HEADER], keys, req, nowMs);
  if (verdict.ok) return verdict.client;
  // An absent header is the normal case and is not a rejection.
  if (verdict.reason !== 'absent') onReject(verdict.reason);
  return {
    ip: normalizeClientAddress(req.ip),
    ua: truncate(typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : ''),
    source: 'proxy',
  };
}

/**
 * Registers the hook that sets `req.client` on every request. Call before any route. The default
 * clock looks up `Date.now` on each call (not a reference taken at load), so a test's fake clock
 * is the one that judges freshness.
 */
export function registerClientResolution(
  app: FastifyInstance,
  keys: readonly AssertionKey[],
  now: () => number = () => Date.now(),
): void {
  app.decorateRequest('client', null as unknown as ClientInfo);
  app.addHook('onRequest', (req: FastifyRequest, _reply, done) => {
    req.client = resolveClient(req, keys, now(), (reason) => {
      clientAssertionRejected.add(1, { assertion_reason: reason });
      logSecurityEvent(app, req, 'client_assertion_rejected', { reason });
    });
    done();
  });
}
