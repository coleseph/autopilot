/**
 * Per-import staging keys (T-203 resume import, ADR-0026 amendment 2026-12-20).
 *
 * The general worker extracts and parses a resume but may never unwrap a user's DEK (ADR-0026). It
 * encrypts the extracted text with a fresh data key for that one import instead. The key is
 * generated under the dedicated import CMK with the encryption context
 * `{ purpose: resume_import, user_id, import_id }`, and only its wrapped form is stored
 * (`resume_imports.wrapped_key`). Text under a staging key is short-lived: the API promotes it to
 * the user's DEK when the user opens it, and the workflow purges what is left after 24 hours.
 *
 * A staging ciphertext carries its own algorithm id (0x03), so a user DEK never opens it and a
 * staging key never opens DEK ciphertext.
 */
import { Alg, type AlgId } from './format.js';
import type { EncryptionContext, KeyManagementService } from './kms.js';
import { UserKey } from './user-key.js';

export const IMPORT_KEY_PURPOSE = 'resume_import';

/** The KMS encryption context of one import's staging key; IAM requires all three entries. */
export function importKeyContext(userId: string, importId: string): EncryptionContext {
  return { purpose: IMPORT_KEY_PURPOSE, user_id: userId, import_id: importId };
}

/** An unwrapped per-import key. Same field API as a user key; destroy it after use. */
export class StagingKey extends UserKey {
  constructor(
    userId: string,
    readonly importId: string,
    dek: Uint8Array,
  ) {
    super(userId, 1, dek);
  }

  protected override get alg(): AlgId {
    return Alg.AES_256_GCM_STAGING;
  }
}

/** True when the ciphertext was written with a staging key (not yet promoted to the user's DEK). */
export function isStagingCiphertext(ciphertext: Uint8Array): boolean {
  return ciphertext.length > 3 && ciphertext[3] === Alg.AES_256_GCM_STAGING;
}

export class ImportKeyService {
  constructor(
    private readonly kms: KeyManagementService,
    /** The import CMK (alias/autopilot/<env>/import); never the key that wraps user DEKs. */
    private readonly keyId: string,
  ) {}

  /** A fresh key for one import, and its wrapped form to store with the import row. */
  async create(
    userId: string,
    importId: string,
  ): Promise<{ readonly key: StagingKey; readonly wrapped: Uint8Array }> {
    const dk = await this.kms.generateDataKey(this.keyId, importKeyContext(userId, importId));
    try {
      return { key: new StagingKey(userId, importId, dk.plaintext), wrapped: dk.wrapped };
    } finally {
      dk.plaintext.fill(0);
    }
  }

  /** Unwraps the stored key; KMS refuses it for any other user or import (encryption context). */
  async open(userId: string, importId: string, wrapped: Uint8Array): Promise<StagingKey> {
    const plain = await this.kms.decrypt(this.keyId, wrapped, importKeyContext(userId, importId));
    try {
      return new StagingKey(userId, importId, plain);
    } finally {
      plain.fill(0);
    }
  }
}
