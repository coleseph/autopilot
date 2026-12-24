/**
 * Small, dependency-free encoders for the session module (T-910). React Native has no Buffer, and
 * its URL and URLSearchParams are partial, so the few shapes the session needs are built here.
 */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** RFC 4648 base64url with no padding. */
export function base64url(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const left = bytes.length - i;
    const n = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    const chars = left >= 3 ? 4 : left + 1;
    for (let c = 0; c < chars; c += 1) out += ALPHABET.charAt((n >> (18 - 6 * c)) & 63);
  }
  return out;
}

/** Decodes base64url (padding optional); null for any character outside the alphabet. */
export function fromBase64url(text: string): Uint8Array | null {
  const clean = text.replace(/=+$/u, '');
  if (!/^[A-Za-z0-9_-]*$/u.test(clean) || clean.length % 4 === 1) return null;
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const ch of clean) {
    buffer = (buffer << 6) | ALPHABET.indexOf(ch);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
    }
  }
  return Uint8Array.from(out);
}

export const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

/** `a=1&b=2`, every key and value percent-encoded. */
export function formEncode(values: Readonly<Record<string, string>>): string {
  return Object.entries(values)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
}

/**
 * Reads `a=1&b=2` into a map that holds only the `wanted` keys, so no key from a URL ever becomes
 * a property name. A key given twice is refused (null), because which one wins is ambiguous.
 */
export function formDecode(
  text: string,
  wanted: readonly string[],
): ReadonlyMap<string, string> | null {
  const out = new Map<string, string>();
  for (const part of text.split('&')) {
    if (part === '') continue;
    const eq = part.indexOf('=');
    let key: string;
    let value: string;
    try {
      key = decodeURIComponent((eq < 0 ? part : part.slice(0, eq)).replace(/\+/gu, ' '));
      value = eq < 0 ? '' : decodeURIComponent(part.slice(eq + 1).replace(/\+/gu, ' '));
    } catch {
      return null;
    }
    if (!wanted.includes(key)) continue;
    if (out.has(key)) return null;
    out.set(key, value);
  }
  return out;
}

/** Compares two strings in time that depends only on their lengths. */
export function sameString(a: string, b: string): boolean {
  const x = utf8(a);
  const y = utf8(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}
