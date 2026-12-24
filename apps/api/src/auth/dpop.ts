/**
 * The mobile refresh proof (T-901 T2b, docs/design/T-901.md): a DPoP-style compact JWS (RFC 9449)
 * signed by the phone's non-exportable P-256 key. Unlike RFC 9449 the header carries no `jwk`: the
 * key is the one stored on the pairing at pairing time, so a proof can only come from that device.
 *
 * Checked in order: header, signature (against the pairing's key), `htm`, `htu`, `iat` within
 * ±MOBILE_PROOF_MAX_SKEW_S, `ath` (T-910: base64url SHA-256 of the refresh token sent with it, so
 * a proof can't be moved to another token), then `jti` is recorded once. The jti is recorded only after everything
 * else passed, so nobody without the key can fill the replay set. Never throws on attacker input.
 */
import { createHash, createPublicKey, verify } from 'node:crypto';
import { MOBILE_PROOF_MAX_SKEW_S, type DevicePublicJwk } from '@autopilot/contracts';
import type { KvStore } from '@autopilot/kv';

export type ProofFailure =
  'malformed' | 'header' | 'signature' | 'htm' | 'htu' | 'iat' | 'ath' | 'replay';

/** RFC 7638 thumbprint of an EC public key: SHA-256 over the required members in lexical order. */
export function jwkThumbprint(jwk: DevicePublicJwk): string {
  const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  return createHash('sha256').update(canonical).digest('base64url');
}

/** True when the JWK is a point on P-256 that node can load as a public key. */
export function isUsableP256Key(jwk: DevicePublicJwk): boolean {
  try {
    const key = createPublicKey({ key: { ...jwk }, format: 'jwk' });
    return key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1';
  } catch {
    return false;
  }
}

const parse = (part: string): Record<string, unknown> | null => {
  try {
    const v: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return v !== null && typeof v === 'object' && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

const signedBy = (jwk: DevicePublicJwk, data: string, signature: Buffer): boolean => {
  try {
    const key = createPublicKey({ key: { ...jwk }, format: 'jwk' });
    return verify('sha256', Buffer.from(data), { key, dsaEncoding: 'ieee-p1363' }, signature);
  } catch {
    return false;
  }
};

const B64U = /^[A-Za-z0-9_-]+$/;
const JTI = /^[A-Za-z0-9_-]{16,128}$/;

export async function verifyRefreshProof(
  kv: KvStore,
  proof: string | undefined,
  key: { readonly jwk: DevicePublicJwk; readonly thumbprint: string },
  expect: {
    readonly htm: string;
    readonly htu: string;
    readonly nowSeconds: number;
    /** The refresh token in the same request: the proof's `ath` must be its SHA-256. */
    readonly refreshToken: string;
  },
): Promise<{ ok: true } | { ok: false; reason: ProofFailure }> {
  const fail = (reason: ProofFailure) => ({ ok: false as const, reason });
  if (!proof || proof.length > 2048) return fail('malformed');
  const parts = proof.split('.');
  if (parts.length !== 3 || !parts.every((p) => B64U.test(p))) return fail('malformed');
  const [h, b, sig] = parts as [string, string, string];
  const head = parse(h);
  // Exactly these two members: no `jwk`, `kid`, `jku` or `x5u` to point at another key.
  if (
    !head ||
    Object.keys(head).length !== 2 ||
    head['typ'] !== 'dpop+jwt' ||
    head['alg'] !== 'ES256'
  )
    return fail('header');
  const signature = Buffer.from(sig, 'base64url');
  if (signature.length !== 64) return fail('signature');
  if (!signedBy(key.jwk, `${h}.${b}`, signature)) return fail('signature');
  const claims = parse(b);
  if (!claims) return fail('malformed');
  if (claims['htm'] !== expect.htm) return fail('htm');
  if (claims['htu'] !== expect.htu) return fail('htu');
  const iat = claims['iat'];
  if (
    typeof iat !== 'number' ||
    !Number.isInteger(iat) ||
    Math.abs(expect.nowSeconds - iat) > MOBILE_PROOF_MAX_SKEW_S
  )
    return fail('iat');
  const ath = claims['ath'];
  const want = createHash('sha256').update(expect.refreshToken).digest('base64url');
  if (typeof ath !== 'string' || ath !== want) return fail('ath');
  const jti = claims['jti'];
  if (typeof jti !== 'string' || !JTI.test(jti)) return fail('malformed');
  // Remembered for the whole window in which its iat is acceptable, on both sides of now.
  const fresh = await kv.setNx(`dpop:${key.thumbprint}:${jti}`, '1', 2 * MOBILE_PROOF_MAX_SKEW_S);
  return fresh ? { ok: true } : fail('replay');
}
