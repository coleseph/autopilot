/**
 * The refresh proof (T-901 T2b, T-910 part 1): a compact JWS, `typ=dpop+jwt`, `alg=ES256`, no key
 * in the header (the API holds the pairing's key), over `{jti, htm, htu, iat, ath}`. `ath` is the
 * SHA-256 of the refresh token it is sent with, so the proof cannot move to another token.
 */
import { authMobileRefresh } from '@autopilot/contracts';
import { base64url, utf8 } from './encoding';
import type { Clock, Crypto, DeviceKey } from './ports';

const HEADER = base64url(utf8(JSON.stringify({ typ: 'dpop+jwt', alg: 'ES256' })));

export const refreshUrlOf = (apiOrigin: string): string => `${apiOrigin}${authMobileRefresh.path}`;

export async function refreshProof(
  ports: { readonly crypto: Crypto; readonly deviceKey: DeviceKey; readonly clock: Clock },
  apiOrigin: string,
  refreshToken: string,
): Promise<string> {
  const claims = {
    jti: base64url(ports.crypto.randomBytes(16)),
    htm: 'POST',
    htu: refreshUrlOf(apiOrigin),
    iat: Math.floor(ports.clock.now() / 1000),
    ath: base64url(await ports.crypto.sha256(utf8(refreshToken))),
  };
  const body = base64url(utf8(JSON.stringify(claims)));
  const signature = await ports.deviceKey.sign(utf8(`${HEADER}.${body}`));
  return `${HEADER}.${body}.${base64url(signature)}`;
}
