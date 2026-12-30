/**
 * The ES256 token signer of every deployed environment (T-890, T-103 section 4). The private key is
 * an asymmetric KMS key and never leaves KMS; only the API's task role may sign with it.
 *
 * At boot `connectKmsSigner` fetches the public half of the signing key and of every other published
 * key, and signs a probe, so a wrong key or a missing permission fails the deploy and not a sign-in.
 * A key id (`kid`) is the RFC 7638 thumbprint of the public key: it needs no setting, and no two
 * keys can share one.
 *
 * Rotation (docs/runbooks/api-process.md): the next key is published first, then signs, and the old
 * one stays published until its last token has expired.
 *
 * A failed signature refuses the request with `TokenSigningError`. There is no second key to fall
 * back to, on purpose.
 */
import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import { AppError } from '@autopilot/contracts';
import { GetPublicKeyCommand, SignCommand, type KMSClient } from '@aws-sdk/client-kms';
import type { TokenSigner, TokenVerifierKeys } from './jwt.js';

/** How long one KMS call may take, retries included. */
export const KMS_CALL_TIMEOUT_MS = 3_000;

export type KmsSignClient = Pick<KMSClient, 'send'>;

/** KMS did not sign: the sign-in is refused (503) and may be tried again. */
export class TokenSigningError extends AppError {
  constructor() {
    super('unavailable', 'Sign-in is unavailable, try again shortly');
    this.name = 'TokenSigningError';
  }
}

/** A key KMS returned that this process must not use. The message is value-free, safe at boot. */
export class TokenKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TokenKeyError';
  }
}

export interface PublicJwk {
  readonly kty: 'EC';
  readonly crv: 'P-256';
  readonly x: string;
  readonly y: string;
}

export function publicJwk(key: KeyObject): PublicJwk {
  const { kty, crv, x, y } = key.export({ format: 'jwk' });
  if (kty !== 'EC' || crv !== 'P-256' || x === undefined || y === undefined)
    throw new TokenKeyError('a token signing key is not an EC P-256 key');
  return { kty, crv, x, y };
}

/** RFC 7638: SHA-256 over the required members in lexical order. */
export function keyThumbprint(key: KeyObject): string {
  const { crv, kty, x, y } = publicJwk(key);
  return createHash('sha256').update(JSON.stringify({ crv, kty, x, y })).digest('base64url');
}

const INT = 0x02;
const SEQUENCE = 0x30;
const COORD = 32;

/** One DER INTEGER at `at` as 32 big-endian bytes, and where the next element starts. */
function derInteger(der: Buffer, at: number): { value: Buffer; next: number } {
  const length = der[at + 1];
  const next = at + 2 + (length ?? 0);
  // P-256 integers take at most 33 bytes (a leading zero keeps them positive).
  if (der[at] !== INT || length === undefined || length < 1 || length > 33 || next > der.length)
    throw new Error('malformed ECDSA signature');
  let value = der.subarray(at + 2, next);
  if (value.length === COORD + 1) {
    if (value[0] !== 0) throw new Error('malformed ECDSA signature');
    value = value.subarray(1);
  }
  return { value: Buffer.concat([Buffer.alloc(COORD - value.length), value]), next };
}

/** KMS answers in DER; a JWT carries the 64-byte `r || s` form (RFC 7518 section 3.4). */
export function derToRaw(der: Buffer): Buffer {
  if (der[0] !== SEQUENCE || der[1] !== der.length - 2)
    throw new Error('malformed ECDSA signature');
  const r = derInteger(der, 2);
  const s = derInteger(der, r.next);
  if (s.next !== der.length) throw new Error('malformed ECDSA signature');
  return Buffer.concat([r.value, s.value]);
}

const deadline = () => ({ abortSignal: AbortSignal.timeout(KMS_CALL_TIMEOUT_MS) });

async function fetchPublicKey(client: KmsSignClient, keyId: string): Promise<KeyObject> {
  const out = await client.send(new GetPublicKeyCommand({ KeyId: keyId }), deadline());
  if (
    out.PublicKey === undefined ||
    out.KeySpec !== 'ECC_NIST_P256' ||
    out.KeyUsage !== 'SIGN_VERIFY'
  )
    throw new TokenKeyError('a token signing key is not an ECC_NIST_P256 signing key');
  return createPublicKey({ key: Buffer.from(out.PublicKey), format: 'der', type: 'spki' });
}

export interface KmsSignerOptions {
  readonly client: KmsSignClient;
  /** The key that signs. */
  readonly keyId: string;
  /** Other keys whose tokens are accepted: the next one before a rotation, the last one after it. */
  readonly publishedKeyIds?: readonly string[];
  /** Told the error class of each failed signature, never its message. */
  readonly onFailure: (errorName: string) => void;
}

export interface KmsSigner {
  readonly signer: TokenSigner;
  readonly keys: TokenVerifierKeys;
}

export async function connectKmsSigner(o: KmsSignerOptions): Promise<KmsSigner> {
  const [signing, ...others] = await Promise.all(
    [o.keyId, ...(o.publishedKeyIds ?? [])].map((id) => fetchPublicKey(o.client, id)),
  );
  if (signing === undefined) throw new TokenKeyError('no token signing key');
  const signer: TokenSigner = {
    kid: keyThumbprint(signing),
    async sign(data) {
      try {
        const out = await o.client.send(
          new SignCommand({
            KeyId: o.keyId,
            Message: createHash('sha256').update(data).digest(),
            MessageType: 'DIGEST',
            SigningAlgorithm: 'ECDSA_SHA_256',
          }),
          deadline(),
        );
        if (out.Signature === undefined) throw new Error('KMS returned no signature');
        const raw = derToRaw(Buffer.from(out.Signature));
        // An alias that was moved to another key would sign tokens nobody accepts.
        if (!verify('sha256', data, { key: signing, dsaEncoding: 'ieee-p1363' }, raw))
          throw new Error('the signature is not of the published key');
        return raw;
      } catch (err) {
        o.onFailure(err instanceof Error ? err.name : 'unknown');
        throw new TokenSigningError();
      }
    },
  };
  await signer.sign(Buffer.from('autopilot token signing probe'));
  return {
    signer,
    keys: { publicKeys: new Map([signing, ...others].map((key) => [keyThumbprint(key), key])) },
  };
}

/**
 * The same signer for a composition that is not async: every token waits for the connection, and
 * until it is up no key is published, so every token is refused. `ready` settles with the boot
 * result; main awaits it before listening, as for the shared KV store.
 */
export function deferredKmsSigner(o: KmsSignerOptions): KmsSigner & { ready: Promise<void> } {
  const publicKeys = new Map<string, KeyObject>();
  let connected: KmsSigner | undefined;
  const ready = connectKmsSigner(o).then((made) => {
    connected = made;
    for (const [kid, key] of made.keys.publicKeys) publicKeys.set(kid, key);
  });
  // Awaited by main; a test that never awaits it must not see an unhandled rejection.
  ready.catch(() => undefined);
  const live = (): KmsSigner => {
    if (connected === undefined) throw new TokenSigningError();
    return connected;
  };
  return {
    signer: {
      get kid() {
        return live().signer.kid;
      },
      sign: async (data) => live().signer.sign(data),
    },
    keys: { publicKeys },
    ready,
  };
}
