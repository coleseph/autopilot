/**
 * Domain claims, the owner's side (T-966 part 3b, D1, D9). Pure helpers: the token, what to
 * publish, and the registrable domain a typed address names. The routes use them; nothing here
 * touches the database.
 */
import { createHash } from 'node:crypto';
import { registrableDomain } from '@autopilot/sources';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** 32 random bytes in unpadded base32: 52 characters of A to Z and 2 to 7 (D9). */
export function claimToken(raw: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of raw) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32.charAt((value >>> (bits - 5)) & 31);
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  return bits > 0 ? out + B32.charAt((value << (5 - bits)) & 31) : out;
}

/** The stored form: sha256 of the token text, the same the verifier compares (`hashClaimToken`). */
export const claimTokenHash = (token: string): Buffer =>
  createHash('sha256').update(token, 'utf8').digest();

/**
 * The registrable domain of what the owner typed: a bare domain, or an address or email on it.
 * Null for an IP address, a public suffix on its own, or anything that is not a domain.
 */
export function claimDomain(input: string): string | null {
  const text = input.trim().toLowerCase();
  const host = text
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .replace(/^.*@/, '')
    .split(/[/?#:]/)[0];
  return host === undefined || host === '' ? null : registrableDomain(host);
}

/** What to publish, in words the owner can copy. */
export function claimInstructions(
  domain: string,
  method: 'dns' | 'file',
  token: string,
): { where: string; value: string } {
  const value = `autopilot-verify=${token}`;
  return method === 'dns'
    ? { where: `TXT record at _autopilot-verify.${domain}`, value }
    : { where: `https://${domain}/.well-known/autopilot-verify.txt`, value };
}
