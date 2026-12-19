/**
 * Key Management Service port (T-104). Production uses AWS KMS (`AwsKms`);
 * tests use the in-process emulator (`LocalKms`). Every call carries an
 * encryption context: T-006's IAM policy only allows the data key with a
 * `user_id` context, and KMS logs the context to CloudTrail.
 */
import {
  DecryptCommand,
  EncryptCommand,
  GenerateDataKeyCommand,
  type KMSClient,
} from '@aws-sdk/client-kms';

export type EncryptionContext = Readonly<Record<string, string>>;

export interface DataKey {
  /** 32-byte AES key. Callers must not log or persist it. */
  readonly plaintext: Uint8Array;
  /** The key wrapped by `keyId`, safe to store. */
  readonly wrapped: Uint8Array;
}

export interface KeyManagementService {
  generateDataKey(keyId: string, context: EncryptionContext): Promise<DataKey>;
  encrypt(keyId: string, plaintext: Uint8Array, context: EncryptionContext): Promise<Uint8Array>;
  decrypt(keyId: string, blob: Uint8Array, context: EncryptionContext): Promise<Uint8Array>;
}

export class KmsError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'KmsError';
  }
}

function required(value: Uint8Array | undefined, what: string): Uint8Array {
  if (value === undefined) throw new KmsError(`KMS returned no ${what}`);
  return value;
}

/** AWS KMS adapter. `client` comes from the app's composition root. */
export class AwsKms implements KeyManagementService {
  constructor(private readonly client: Pick<KMSClient, 'send'>) {}

  async generateDataKey(keyId: string, context: EncryptionContext): Promise<DataKey> {
    const out = await this.client.send(
      new GenerateDataKeyCommand({
        KeyId: keyId,
        KeySpec: 'AES_256',
        EncryptionContext: { ...context },
      }),
    );
    return {
      plaintext: required(out.Plaintext, 'plaintext'),
      wrapped: required(out.CiphertextBlob, 'ciphertext'),
    };
  }

  async encrypt(
    keyId: string,
    plaintext: Uint8Array,
    context: EncryptionContext,
  ): Promise<Uint8Array> {
    const out = await this.client.send(
      new EncryptCommand({ KeyId: keyId, Plaintext: plaintext, EncryptionContext: { ...context } }),
    );
    return required(out.CiphertextBlob, 'ciphertext');
  }

  async decrypt(keyId: string, blob: Uint8Array, context: EncryptionContext): Promise<Uint8Array> {
    // KeyId pins the expected key, so a blob wrapped by another key is refused.
    const out = await this.client.send(
      new DecryptCommand({ KeyId: keyId, CiphertextBlob: blob, EncryptionContext: { ...context } }),
    );
    return required(out.Plaintext, 'plaintext');
  }
}
