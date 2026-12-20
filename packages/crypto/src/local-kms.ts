/**
 * In-process KMS emulator for tests and local development (T-104 AC 4).
 * Same contract as AWS KMS for what Autopilot uses: data keys, encrypt and
 * decrypt bound to an encryption context, decrypt pinned to a key id, and
 * disabled keys. Never use it outside tests or local dev: its master keys live
 * in memory.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import {
  KmsError,
  type DataKey,
  type EncryptionContext,
  type KeyManagementService,
} from './kms.js';

function canonical(context: EncryptionContext): Buffer {
  const sorted = Object.keys(context)
    .sort()
    .map((k) => [k, context[k]]);
  return Buffer.from(JSON.stringify(sorted), 'utf8');
}

export class LocalKms implements KeyManagementService {
  private readonly keys = new Map<string, { material: Buffer; enabled: boolean }>();
  /** Every call, for assertions on context and key use. */
  readonly calls: { op: string; keyId: string; context: EncryptionContext }[] = [];

  createKey(): string {
    const keyId = `local:${randomUUID()}`;
    this.keys.set(keyId, { material: randomBytes(32), enabled: true });
    return keyId;
  }

  /**
   * Dev only (T-701 dev:stack): a key whose material is derived from a seed the local processes
   * share, so data the API wrapped can be unwrapped by a worker. The same seed and label always
   * give the same key id and material. The seed must be at least 32 bytes.
   */
  deriveKey(seed: Uint8Array, label: string): string {
    if (seed.length < 32) throw new KmsError('local KMS seed must be at least 32 bytes');
    if (!/^[a-z][a-z0-9-]{0,62}$/.test(label)) throw new KmsError('invalid local key label');
    const keyId = `local:${label}`;
    const material = Buffer.from(hkdfSync('sha256', seed, 'autopilot-local-kms', label, 32));
    this.keys.set(keyId, { material, enabled: true });
    return keyId;
  }

  disableKey(keyId: string): void {
    const key = this.keys.get(keyId);
    if (key) key.enabled = false;
  }

  private key(keyId: string) {
    const key = this.keys.get(keyId);
    if (!key) throw new KmsError(`NotFoundException: ${keyId}`);
    if (!key.enabled) throw new KmsError(`DisabledException: ${keyId}`);
    return key;
  }

  encrypt(keyId: string, plaintext: Uint8Array, context: EncryptionContext): Promise<Uint8Array> {
    this.calls.push({ op: 'encrypt', keyId, context });
    const { material } = this.key(keyId);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', material, iv);
    cipher.setAAD(canonical(context));
    const body = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
    const id = Buffer.from(keyId, 'utf8');
    return Promise.resolve(new Uint8Array(Buffer.concat([Buffer.of(id.length), id, iv, body])));
  }

  decrypt(keyId: string, blob: Uint8Array, context: EncryptionContext): Promise<Uint8Array> {
    this.calls.push({ op: 'decrypt', keyId, context });
    const buf = Buffer.from(blob);
    const idLen = buf[0] ?? 0;
    const blobKeyId = buf.subarray(1, 1 + idLen).toString('utf8');
    if (blobKeyId !== keyId) return Promise.reject(new KmsError('IncorrectKeyException'));
    const { material } = this.key(keyId);
    const iv = buf.subarray(1 + idLen, 13 + idLen);
    const rest = buf.subarray(13 + idLen);
    try {
      const decipher = createDecipheriv('aes-256-gcm', material, iv, { authTagLength: 16 });
      decipher.setAAD(canonical(context));
      decipher.setAuthTag(rest.subarray(rest.length - 16));
      return Promise.resolve(
        new Uint8Array(
          Buffer.concat([decipher.update(rest.subarray(0, rest.length - 16)), decipher.final()]),
        ),
      );
    } catch (err) {
      return Promise.reject(new KmsError('InvalidCiphertextException', { cause: err }));
    }
  }

  async generateDataKey(keyId: string, context: EncryptionContext): Promise<DataKey> {
    this.calls.push({ op: 'generateDataKey', keyId, context });
    const plaintext = new Uint8Array(randomBytes(32));
    const wrapped = await this.encrypt(keyId, plaintext, context);
    this.calls.pop();
    return { plaintext, wrapped };
  }
}
