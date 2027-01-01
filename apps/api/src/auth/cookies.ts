/** Cookie parsing, serialisation and HMAC signing (T-103 section 4). */
import { createHmac, timingSafeEqual } from 'node:crypto';

export const COOKIE = {
  session: '__Host-ap_session',
  context: '__Host-ap_ctx',
  stepUp: '__Host-ap_stepup',
  csrf: '__Host-ap_csrf',
  state: '__Host-ap_state',
  /** T-991: the keyed hash of an invitation code entered before sign-in, signed. */
  invite: '__Host-ap_invite',
  /** T-510 CO-21: a random device id, kept across sign-out (design D7). */
  device: '__Host-ap_device',
  /** T-863: a visitor without an account. The only copy of the token that opens what they said. */
  start: '__Host-ap_start',
} as const;

export interface CookieOptions {
  readonly maxAgeSeconds?: number;
  /** The CSRF cookie is read by the web app, so it is the one cookie that is not HttpOnly. */
  readonly httpOnly?: boolean;
}

export interface SetCookie {
  readonly name: string;
  readonly value: string;
  readonly options: CookieOptions;
}

export function parseCookies(header: string | string[] | undefined): Record<string, string> {
  // A Map keeps attacker-chosen names (`__proto__`, `constructor`) out of object property writes.
  const out = new Map<string, string>();
  const raw = Array.isArray(header) ? header.join('; ') : header;
  if (!raw) return {};
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    const name = part.slice(0, i).trim();
    if (out.has(name)) continue;
    try {
      out.set(name, decodeURIComponent(part.slice(i + 1).trim()));
    } catch {
      // A malformed escape (e.g. `%E0`) is attacker input: skip the cookie, never throw.
    }
  }
  return Object.fromEntries(out);
}

/** `__Host-` cookies require Secure, Path=/ and no Domain. */
export function serializeCookie(name: string, value: string, options: CookieOptions = {}): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'Secure', 'SameSite=Lax'];
  if (options.httpOnly !== false) parts.push('HttpOnly');
  if (options.maxAgeSeconds !== undefined) parts.push(`Max-Age=${String(options.maxAgeSeconds)}`);
  return parts.join('; ');
}

export function clearCookie(name: string): SetCookie {
  return { name, value: '', options: { maxAgeSeconds: 0 } };
}

const b64u = (b: Buffer) => b.toString('base64url');

export function hmac(key: Uint8Array | string, data: string): string {
  return b64u(createHmac('sha256', key).update(data).digest());
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** `payload.signature`; the payload is base64url JSON. */
export function signPayload(key: Uint8Array | string, payload: unknown): string {
  const body = b64u(Buffer.from(JSON.stringify(payload)));
  return `${body}.${hmac(key, body)}`;
}

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- caller states the payload shape it signed
export function verifyPayload<T>(key: Uint8Array | string, token: string | undefined): T | null {
  if (!token) return null;
  const dot = token.lastIndexOf('.');
  if (dot < 1) return null;
  const body = token.slice(0, dot);
  if (!safeEqual(token.slice(dot + 1), hmac(key, body))) return null;
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T;
  } catch {
    return null;
  }
}
