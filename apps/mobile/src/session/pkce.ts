/** PKCE (RFC 7636, S256) and `state` for the sign-in round trip (T-910 section 4). */
import { base64url, utf8 } from './encoding';
import type { Crypto } from './ports';

export interface PkcePair {
  /** 32 random bytes, base64url: 43 characters. Held in memory only. */
  readonly verifier: string;
  readonly challenge: string;
}

export async function newPkce(crypto: Crypto): Promise<PkcePair> {
  const verifier = base64url(crypto.randomBytes(32));
  const challenge = base64url(await crypto.sha256(utf8(verifier)));
  return { verifier, challenge };
}

/** 32 random bytes, base64url: matched against the return link in constant time. */
export const newState = (crypto: Crypto): string => base64url(crypto.randomBytes(32));
