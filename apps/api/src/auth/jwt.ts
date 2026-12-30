/**
 * Minimal ES256 JWT for extension access tokens (T-103 section 4). The header
 * is pinned: `alg` must be ES256 and `kid` must be on the allowlist, so `none`
 * and HS256 downgrade attacks fail before any signature check.
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import type { KeyObject } from 'node:crypto';

export interface TokenSigner {
  readonly kid: string;
  sign(data: Buffer): Promise<Buffer>;
}

export interface TokenVerifierKeys {
  /** kid to public key; only these keys are accepted. */
  readonly publicKeys: ReadonlyMap<string, KeyObject>;
}

/**
 * Signer holding a P-256 key in this process: dev, test, and a staging process given a PEM. Deployed
 * environments sign with KMS (kms-signer.ts), and prod accepts nothing else.
 */
export class LocalEs256Signer implements TokenSigner {
  readonly publicKey: KeyObject;
  private readonly privateKey: KeyObject;

  constructor(
    readonly kid: string,
    privateKeyPem?: string,
  ) {
    if (privateKeyPem) {
      this.privateKey = createPrivateKey(privateKeyPem);
      this.publicKey = createPublicKey(this.privateKey);
    } else {
      const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      this.privateKey = pair.privateKey;
      this.publicKey = pair.publicKey;
    }
  }

  sign(data: Buffer): Promise<Buffer> {
    return Promise.resolve(
      sign('sha256', data, { key: this.privateKey, dsaEncoding: 'ieee-p1363' }),
    );
  }
}

const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

export async function signJwt(
  signer: TokenSigner,
  claims: Record<string, unknown>,
): Promise<string> {
  const head = enc({ alg: 'ES256', typ: 'JWT', kid: signer.kid });
  const body = enc(claims);
  const signature = await signer.sign(Buffer.from(`${head}.${body}`));
  return `${head}.${body}.${signature.toString('base64url')}`;
}

export interface VerifyOptions {
  readonly audience: string;
  readonly issuer: string;
  readonly nowSeconds: number;
  readonly leewaySeconds?: number;
}

/** Returns the claims, or null for any defect (never throws on attacker input). */
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- caller states the claims it expects
export function verifyJwt<T extends Record<string, unknown>>(
  token: string,
  keys: TokenVerifierKeys,
  opts: VerifyOptions,
): T | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [h, b, s] = parts as [string, string, string];
  try {
    const head = JSON.parse(Buffer.from(h, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
    if (head['alg'] !== 'ES256' || typeof head['kid'] !== 'string') return null;
    const key = keys.publicKeys.get(head['kid']);
    if (!key) return null;
    const signature = Buffer.from(s, 'base64url');
    if (signature.length !== 64) return null;
    const ok = verify(
      'sha256',
      Buffer.from(`${h}.${b}`),
      { key, dsaEncoding: 'ieee-p1363' },
      signature,
    );
    if (!ok) return null;
    const claims = JSON.parse(Buffer.from(b, 'base64url').toString('utf8')) as T;
    const leeway = opts.leewaySeconds ?? 30;
    const exp = claims['exp'];
    const iat = claims['iat'];
    if (typeof exp !== 'number' || typeof iat !== 'number') return null;
    if (exp + leeway < opts.nowSeconds || iat - leeway > opts.nowSeconds) return null;
    if (claims['aud'] !== opts.audience || claims['iss'] !== opts.issuer) return null;
    return claims;
  } catch {
    return null;
  }
}
