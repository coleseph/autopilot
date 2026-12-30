/**
 * A KMS that holds ES256 keys in memory (T-890). It signs the digest it is given and nothing else,
 * as KMS does with MessageType DIGEST, so a signer that hashed wrongly would fail to verify. Node has
 * no call that signs a bare digest, so the ECDSA equation is written out here; the point comes from
 * node:crypto.
 */
import { createECDH, generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';
import { GetPublicKeyCommand, SignCommand } from '@aws-sdk/client-kms';
import type { KmsSignClient } from '../src/auth/kms-signer';

const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const big = (b: Uint8Array): bigint => BigInt(`0x${Buffer.from(b).toString('hex')}`);
const bytes = (v: bigint): Buffer => Buffer.from(v.toString(16).padStart(64, '0'), 'hex');

function inverse(a: bigint): bigint {
  let [r0, r1, t0, t1] = [N, a % N, 0n, 1n];
  while (r1 !== 0n) {
    const q = r0 / r1;
    [r0, r1, t0, t1] = [r1, r0 - q * r1, t1, t0 - q * t1];
  }
  return ((t0 % N) + N) % N;
}

/** Minimal DER integer: no padding, and a leading zero only when the top bit is set. */
function derInt(v: bigint): Buffer {
  let hex = v.toString(16);
  if (hex.length % 2 === 1) hex = `0${hex}`;
  if (parseInt(hex.slice(0, 2), 16) >= 0x80) hex = `00${hex}`;
  const body = Buffer.from(hex, 'hex');
  return Buffer.concat([Buffer.from([0x02, body.length]), body]);
}

export function derSignature(r: bigint, s: bigint): Buffer {
  const body = Buffer.concat([derInt(r), derInt(s)]);
  return Buffer.concat([Buffer.from([0x30, body.length]), body]);
}

function signDigest(privateKey: KeyObject, digest: Uint8Array): Buffer {
  const d = big(Buffer.from(privateKey.export({ format: 'jwk' }).d ?? '', 'base64url'));
  const nonce = (big(randomBytes(32)) % (N - 1n)) + 1n;
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(bytes(nonce));
  const r = big(ecdh.getPublicKey().subarray(1, 33)) % N;
  const s = (inverse(nonce) * (big(digest) + r * d)) % N;
  return derSignature(r, s);
}

export class FakeTokenKms implements KmsSignClient {
  private readonly pairs = new Map<string, { publicKey: KeyObject; privateKey: KeyObject }>();
  /** Every key id asked to sign, in order. */
  readonly signedWith: string[] = [];
  /** Thrown by the next Sign calls while set. */
  signError: Error | undefined;
  keySpec = 'ECC_NIST_P256';

  constructor(...keyIds: string[]) {
    for (const id of keyIds) this.setKey(id);
  }

  /** Makes (or replaces) the key behind an id, as moving an alias would. */
  setKey(id: string): void {
    this.pairs.set(id, generateKeyPairSync('ec', { namedCurve: 'P-256' }));
  }

  send = ((command: unknown) =>
    Promise.resolve().then(() => this.answer(command))) as unknown as KmsSignClient['send'];

  private answer(command: unknown): object {
    if (command instanceof GetPublicKeyCommand) {
      return {
        PublicKey: this.pair(command.input.KeyId).publicKey.export({ format: 'der', type: 'spki' }),
        KeySpec: this.keySpec,
        KeyUsage: 'SIGN_VERIFY',
      };
    }
    if (!(command instanceof SignCommand)) throw new Error('unexpected KMS call');
    const { KeyId, Message, MessageType, SigningAlgorithm } = command.input;
    this.signedWith.push(KeyId ?? '');
    if (this.signError !== undefined) throw this.signError;
    // What the API role's policy allows, and nothing more (infra compute.ts DeviceTokenSign).
    if (MessageType !== 'DIGEST' || SigningAlgorithm !== 'ECDSA_SHA_256' || Message?.length !== 32)
      throw new Error('AccessDeniedException');
    return { Signature: signDigest(this.pair(KeyId).privateKey, Message) };
  }

  private pair(id: string | undefined) {
    const pair = this.pairs.get(id ?? '');
    if (pair === undefined) throw new Error('NotFoundException');
    return pair;
  }
}
