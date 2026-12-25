/**
 * The platform's secure random source and SHA-256 (T-910 section 2), through expo-crypto. The
 * PKCE verifier, `state` and proof `jti` all come from here, never from Math.random.
 */
import { CryptoDigestAlgorithm, digest, getRandomBytes } from 'expo-crypto';
import type { Crypto } from '../ports';

export function expoCrypto(): Crypto {
  return {
    randomBytes(n: number): Uint8Array {
      return getRandomBytes(n);
    },
    async sha256(data: Uint8Array): Promise<Uint8Array> {
      // Copy into a fresh buffer, so a view over a larger buffer hashes only its own bytes.
      return new Uint8Array(await digest(CryptoDigestAlgorithm.SHA256, data.slice()));
    },
  };
}
