/**
 * The data key of one copy an employer receives (T-969 D8, docs/design/T-969.md). The copy belongs to
 * the organisation, so it is never sealed under the candidate's key: each copy has a key of its own,
 * wrapped by the `shared-copies` KMS key with the context `{ org_id, copy_id }`. Deleting the one
 * wrapped key makes the copy and its files unreadable.
 *
 * A copy's ciphertext carries its own algorithm id (0x05): a user's key never opens it, and a copy's key
 * never opens a user's data.
 */
import { Alg, type AlgId, type Ciphertext, type FieldRef } from './format.js';
import type { EncryptionContext, KeyManagementService } from './kms.js';
import { ObjectAccessError } from './objects.js';
import { UserKey } from './user-key.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The KMS encryption context of one copy; IAM requires both entries. */
export const sharedCopyContext = (orgId: string, copyId: string): EncryptionContext => ({
  org_id: orgId,
  copy_id: copyId,
});

/** Every object of a copy lives under its own prefix, so one copy can never name another's file. */
export function sharedObjectKey(orgId: string, copyId: string, fileId: string): string {
  if (![orgId, copyId, fileId].every((id) => UUID.test(id)))
    throw new ObjectAccessError('organisation, copy and file ids must be UUIDs');
  return `shared/${orgId}/${copyId}/${fileId}`;
}

/** An unwrapped key of one copy; destroy it after use. */
export class SharedCopyKey {
  readonly #key: CopyCipher;

  constructor(
    readonly orgId: string,
    readonly copyId: string,
    dek: Uint8Array,
  ) {
    this.#key = new CopyCipher(orgId, 1, dek);
  }

  /** Where a sealed value of this copy lives; `rowId` is the copy for the payload, the file for a file. */
  private ref(column: 'enc_payload' | 'file', rowId: string): FieldRef {
    // The organisation takes the owner's place; every copy has a key of its own.
    return { userId: this.orgId, table: 'shared_applications', column, rowId };
  }

  sealPayload(json: string): Ciphertext {
    return this.#key.encrypt(this.ref('enc_payload', this.copyId), json);
  }

  openPayload(sealed: Uint8Array): string {
    return this.#key.decryptString(this.ref('enc_payload', this.copyId), sealed);
  }

  sealFile(fileId: string, bytes: Uint8Array): Ciphertext {
    return this.#key.encrypt(this.ref('file', fileId), bytes);
  }

  openFile(fileId: string, sealed: Uint8Array): Uint8Array {
    return this.#key.decrypt(this.ref('file', fileId), sealed);
  }

  destroy(): void {
    this.#key.destroy();
  }
}

class CopyCipher extends UserKey {
  protected override get alg(): AlgId {
    return Alg.AES_256_GCM_SHARED;
  }
}

export class SharedCopyKeyService {
  constructor(
    private readonly kms: KeyManagementService,
    /** The shared-copies CMK (alias/autopilot/<env>/sharedcopies); never the key that wraps user DEKs. */
    private readonly keyId: string,
  ) {}

  /** A fresh key for one copy, and its wrapped form to store with the row. */
  async create(
    orgId: string,
    copyId: string,
  ): Promise<{ readonly key: SharedCopyKey; readonly wrapped: Uint8Array }> {
    const dk = await this.kms.generateDataKey(this.keyId, sharedCopyContext(orgId, copyId));
    try {
      return { key: new SharedCopyKey(orgId, copyId, dk.plaintext), wrapped: dk.wrapped };
    } finally {
      dk.plaintext.fill(0);
    }
  }

  /** Unwraps the stored key; KMS refuses it for any other organisation or copy (encryption context). */
  async open(orgId: string, copyId: string, wrapped: Uint8Array): Promise<SharedCopyKey> {
    const plain = await this.kms.decrypt(this.keyId, wrapped, sharedCopyContext(orgId, copyId));
    try {
      return new SharedCopyKey(orgId, copyId, plain);
    } finally {
      plain.fill(0);
    }
  }
}
