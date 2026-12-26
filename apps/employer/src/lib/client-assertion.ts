/**
 * T-965 part 5 (T-802): the employer web task tells the employer API who the visitor is. Behind
 * the load balancer the API sees only this task, so every call carries `X-AP-Client`, an HMAC of
 * the visitor's address and user agent bound to the method, the path and a 30 s window.
 *
 * The key is the employer one (`EMPLOYER_CLIENT_ASSERTION_KEYS`), never the candidate web's, so
 * neither web app can speak for the other's visitors. The address is the Nth entry from the right
 * of X-Forwarded-For (`EMPLOYER_TRUST_PROXY_HOPS`, default 1: the one the load balancer appended).
 * An inbound `X-AP-Client` is never forwarded: api.ts builds every outbound header itself.
 */
import { createHmac } from 'node:crypto';
import {
  CLIENT_ASSERTION_HEADER,
  CLIENT_ASSERTION_MAX_UA_BYTES,
  clientAssertionInput,
  normalizeClientAddress,
  type ClientAssertionPayload,
} from '@autopilot/contracts/employer';
import { ASSERTION_KEYS_FORMAT } from './client-assertion-keys.js';

interface AssertionKey {
  readonly version: number;
  readonly key: Buffer;
}

/** `1:<base64 of 32 bytes>,2:...`; the first key signs. Anything that does not parse means none. */
function parseAssertionKeys(raw: string | undefined): AssertionKey[] {
  if (raw === undefined || !ASSERTION_KEYS_FORMAT.test(raw)) return [];
  return raw.split(',').map((part) => {
    const [v, b64] = part.split(':') as [string, string];
    return { version: Number(v), key: Buffer.from(b64, 'base64') };
  });
}

export function visitorAddress(forwardedFor: string | null, hops = 1): string | null {
  const entries = (forwardedFor ?? '')
    .split(',')
    .map((e) => e.trim())
    .filter((e) => e !== '');
  return normalizeClientAddress(entries[entries.length - hops]);
}

export interface Visitor {
  readonly forwardedFor: string | null;
  readonly userAgent: string;
}

/** Signs one call; with no key it adds nothing (the API then uses its proxy address). */
export function assertionHeader(
  visitor: Visitor,
  method: string,
  path: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
  nowMs = Date.now(),
): Record<string, string> {
  const signing = parseAssertionKeys(env.EMPLOYER_CLIENT_ASSERTION_KEYS)[0];
  if (signing === undefined) return {};
  const hops = Math.max(1, Number(env.EMPLOYER_TRUST_PROXY_HOPS ?? '1') || 1);
  const payload: ClientAssertionPayload = {
    kid: signing.version,
    ip: visitorAddress(visitor.forwardedFor, hops),
    ua: Buffer.from(visitor.userAgent)
      .subarray(0, CLIENT_ASSERTION_MAX_UA_BYTES)
      .toString()
      .replace(/\uFFFD+$/u, ''),
    ts: Math.floor(nowMs / 1000),
    m: method,
    p: path,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = createHmac('sha256', signing.key)
    .update(clientAssertionInput(body))
    .digest('base64url');
  return { [CLIENT_ASSERTION_HEADER]: `v1.${body}.${mac}` };
}
