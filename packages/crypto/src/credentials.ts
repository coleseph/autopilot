/**
 * Third-party credentials (flag K: Gmail tokens, push secrets) are encrypted
 * by KMS directly with a dedicated key, separate from user DEKs (TM-INB-01).
 * Only roles granted that key (the Gmail worker) can decrypt. The encryption
 * context binds each value to its user, table, column and row.
 */
import {
  Alg,
  brand,
  CiphertextFormatError,
  decodeHeader,
  encodeHeader,
  HEADER_BYTES,
  kmsContextFor,
} from './format.js';
import type { Ciphertext, FieldRef } from './format.js';
import type { KeyManagementService } from './kms.js';

export class CredentialCipher {
  constructor(
    private readonly kms: KeyManagementService,
    /** Dedicated credentials key; must differ from the DEK wrapping key. */
    private readonly keyId: string,
    private readonly keyVersion = 1,
  ) {}

  async encrypt(ref: FieldRef, secret: string): Promise<Ciphertext> {
    const blob = await this.kms.encrypt(
      this.keyId,
      Buffer.from(secret, 'utf8'),
      kmsContextFor(ref),
    );
    const header = encodeHeader(Alg.KMS_DIRECT, this.keyVersion);
    const out = new Uint8Array(HEADER_BYTES + blob.length);
    out.set(header, 0);
    out.set(blob, HEADER_BYTES);
    return brand(out);
  }

  async decrypt(ref: FieldRef, ciphertext: Uint8Array): Promise<string> {
    if (decodeHeader(ciphertext).alg !== Alg.KMS_DIRECT)
      throw new CiphertextFormatError('not a credential ciphertext');
    const plain = await this.kms.decrypt(
      this.keyId,
      ciphertext.subarray(HEADER_BYTES),
      kmsContextFor(ref),
    );
    const text = Buffer.from(plain).toString('utf8');
    plain.fill(0);
    return text;
  }
}
