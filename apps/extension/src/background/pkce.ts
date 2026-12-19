/** PKCE (RFC 7636, S256) and pairing state for the extension pairing flow (T-408 §4). */

export interface CryptoLike {
  getRandomValues<T extends Uint8Array>(a: T): T;
  readonly subtle: { digest(alg: 'SHA-256', data: Uint8Array): Promise<ArrayBuffer> };
}

export function base64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** 32 random bytes as base64url: 43 characters, the RFC 7636 minimum length. */
export function randomToken(crypto: CryptoLike): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

export async function challengeFor(crypto: CryptoLike, verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}
