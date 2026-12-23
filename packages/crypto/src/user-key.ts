/**
 * A user's data encryption key (DEK), unwrapped (T-104). Encrypt/decrypt are
 * synchronous and do no I/O, so they may run inside withUserTx; getting the
 * key (KMS) must happen before the transaction.
 */
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import {
  aadFor,
  Alg,
  brand,
  CiphertextFormatError,
  decodeHeader,
  encodeHeader,
  HEADER_BYTES,
} from './format.js';
import type { AlgId, Ciphertext, FieldRef } from './format.js';

const IV_BYTES = 12;
const TAG_BYTES = 16;

export class DecryptionError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'DecryptionError';
  }
}

export class UserKey {
  readonly #key: Buffer;
  #destroyed = false;

  constructor(
    readonly userId: string,
    readonly version: number,
    dek: Uint8Array,
  ) {
    if (dek.length !== 32) throw new Error('DEK must be 32 bytes');
    this.#key = Buffer.from(dek);
  }

  private material(): Buffer {
    if (this.#destroyed) throw new DecryptionError('key has been destroyed');
    return this.#key;
  }

  /** The envelope algorithm this key writes and accepts (a staging key overrides it). */
  protected get alg(): AlgId {
    return Alg.AES_256_GCM_DEK;
  }

  private checkRef(ref: FieldRef): void {
    if (ref.userId !== this.userId) throw new DecryptionError('field belongs to another user');
  }

  encrypt(ref: FieldRef, plaintext: Uint8Array | string): Ciphertext {
    this.checkRef(ref);
    const data = typeof plaintext === 'string' ? Buffer.from(plaintext, 'utf8') : plaintext;
    const header = encodeHeader(this.alg, this.version);
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.material(), iv);
    cipher.setAAD(aadFor(header, ref));
    const body = Buffer.concat([cipher.update(data), cipher.final()]);
    return brand(new Uint8Array(Buffer.concat([header, iv, body, cipher.getAuthTag()])));
  }

  decrypt(ref: FieldRef, ciphertext: Uint8Array): Uint8Array {
    this.checkRef(ref);
    const header = decodeHeader(ciphertext);
    if (header.alg !== this.alg)
      throw new CiphertextFormatError('ciphertext is for another key kind');
    if (header.keyVersion !== this.version) {
      throw new DecryptionError(
        `ciphertext key version ${header.keyVersion} ≠ key version ${this.version}`,
      );
    }
    if (ciphertext.length < HEADER_BYTES + IV_BYTES + TAG_BYTES)
      throw new CiphertextFormatError('truncated');
    const buf = Buffer.from(ciphertext);
    const iv = buf.subarray(HEADER_BYTES, HEADER_BYTES + IV_BYTES);
    const tag = buf.subarray(buf.length - TAG_BYTES);
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.material(), iv, {
        authTagLength: TAG_BYTES,
      });
      decipher.setAAD(aadFor(buf.subarray(0, HEADER_BYTES), ref));
      decipher.setAuthTag(tag);
      const body = buf.subarray(HEADER_BYTES + IV_BYTES, buf.length - TAG_BYTES);
      return new Uint8Array(Buffer.concat([decipher.update(body), decipher.final()]));
    } catch (err) {
      throw new DecryptionError(
        'authentication failed (wrong row, column, user, key or tampered)',
        { cause: err },
      );
    }
  }

  decryptString(ref: FieldRef, ciphertext: Uint8Array): string {
    return Buffer.from(this.decrypt(ref, ciphertext)).toString('utf8');
  }

  /**
   * Keyed digest bound to this key and a purpose label: HMAC-SHA256 under a key derived from the
   * DEK with HKDF (info = label). Equal input gives an equal digest for the same key version, so it
   * proves a stored value is unchanged to whoever holds the key, and means nothing without it
   * (crypto-shredding the key makes every such digest unguessable).
   */
  hmac(label: string, data: Uint8Array | string): string {
    if (label === '') throw new Error('hmac label is required');
    const derived = Buffer.from(
      hkdfSync('sha256', this.material(), Buffer.alloc(0), `autopilot:hmac:${label}`, 32),
    );
    try {
      return createHmac('sha256', derived).update(data).digest('hex');
    } finally {
      derived.fill(0);
    }
  }

  /** Zero the key material (cache eviction, shred). */
  destroy(): void {
    this.#key.fill(0);
    this.#destroyed = true;
  }
}
