/**
 * T-802: the web task tells the API who the visitor is. Behind the load balancer the API sees only this
 * task, so every request to it carries `X-AP-Client`, an HMAC-signed statement of the visitor's address
 * and user agent bound to the request's method and path and to a 30 s window (docs/design/T-802.md).
 *
 * The visitor's address is the Nth entry from the right of X-Forwarded-For (`WEB_TRUST_PROXY_HOPS`,
 * default 1: the entry the load balancer appended), never one the browser typed. An inbound
 * `X-AP-Client` from the browser is never forwarded: every outbound header here is built from an
 * allowlist, and a test pins that.
 */
import { createHmac } from 'node:crypto';
import { parseAssertionKeys, type AssertionKey } from './client-assertion-keys.js';
import { validTraceparent } from './trace.js';
import {
  CLIENT_ASSERTION_HEADER,
  CLIENT_ASSERTION_MAX_UA_BYTES,
  clientAssertionInput,
  normalizeClientAddress,
  type ClientAssertionPayload,
} from '@autopilot/contracts';

/** The visitor's address from the proxy chain: `hops` entries from the right, validated. */
export function visitorAddress(headers: Headers, hops = 1): string | null {
  const entries = (headers.get('x-forwarded-for') ?? '')
    .split(',')
    .map((e) => e.trim())
    .filter((e) => e !== '');
  return normalizeClientAddress(entries[entries.length - hops]);
}

export function signClientAssertion(input: {
  keys: readonly AssertionKey[];
  ip: string | null;
  ua: string;
  method: string;
  path: string;
  nowMs?: number;
}): string | null {
  const signing = input.keys[0];
  if (signing === undefined) return null;
  const payload: ClientAssertionPayload = {
    kid: signing.version,
    ip: input.ip,
    ua: Buffer.from(input.ua)
      .subarray(0, CLIENT_ASSERTION_MAX_UA_BYTES)
      .toString()
      .replace(/\uFFFD+$/u, ''),
    ts: Math.floor((input.nowMs ?? Date.now()) / 1000),
    m: input.method,
    p: input.path,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = createHmac('sha256', signing.key)
    .update(clientAssertionInput(body))
    .digest('base64url');
  return `v1.${body}.${mac}`;
}

export { parseAssertionKeys, type AssertionKey } from './client-assertion-keys.js';

export type SignRequest = (method: string, path: string) => Record<string, string>;

/** A signer for one incoming request. With no key configured it adds nothing (the API then uses the proxy path). */
export function signerFor(
  headers: Headers,
  env: Readonly<Record<string, string | undefined>> = process.env,
): SignRequest {
  const keys = parseAssertionKeys(env.CLIENT_ASSERTION_KEYS);
  const hops = Math.max(1, Number(env.WEB_TRUST_PROXY_HOPS ?? '1') || 1);
  const ip = visitorAddress(headers, hops);
  const ua = headers.get('user-agent') ?? '';
  // T-817: the request's trace id (minted by the proxy) goes to the API on every call.
  const traceparent = validTraceparent(headers.get('traceparent'));
  return (method, path) => {
    const value = signClientAssertion({ keys, ip, ua, method, path });
    return {
      ...(value === null ? {} : { [CLIENT_ASSERTION_HEADER]: value }),
      ...(traceparent === undefined ? {} : { traceparent }),
    };
  };
}
