/**
 * Per-note keys (T-741 "start without a resume", docs/design/T-741.md D4, ADR-0026 amendment).
 *
 * A draft of the person's own words is stored under a key of its own, so that the general worker,
 * which may never unwrap a user's DEK, can open it and write what it read. The API makes the key
 * (it is the one that receives the words) and the worker opens it. The key is generated under the
 * same CMK as import keys with the encryption context `{ purpose: experience_note, user_id,
 * note_id }`; IAM demands all three entries, and KMS refuses a key made for an import (a different
 * purpose), for another user or for another note. Only the wrapped form is stored
 * (`experience_notes.wrapped_key`); the row is deleted at confirm, on request, or after 24 hours.
 *
 * A note ciphertext carries the staging algorithm id (0x03), so a user DEK never opens it.
 */
import { Alg, type AlgId } from './format.js';
import type { EncryptionContext, KeyManagementService } from './kms.js';
import { UserKey } from './user-key.js';

export const NOTE_KEY_PURPOSE = 'experience_note';

/** The KMS encryption context of one note's key; IAM requires all three entries. */
export function noteKeyContext(userId: string, noteId: string): EncryptionContext {
  return { purpose: NOTE_KEY_PURPOSE, user_id: userId, note_id: noteId };
}

/** An unwrapped per-note key. Same field API as a user key; destroy it after use. */
export class NoteKey extends UserKey {
  constructor(
    userId: string,
    readonly noteId: string,
    dek: Uint8Array,
  ) {
    super(userId, 1, dek);
  }

  protected override get alg(): AlgId {
    return Alg.AES_256_GCM_STAGING;
  }
}

export class NoteKeyService {
  constructor(
    private readonly kms: KeyManagementService,
    /** The import CMK (alias/autopilot/<env>/import); never the key that wraps user DEKs. */
    private readonly keyId: string,
  ) {}

  /** A fresh key for one note, and its wrapped form to store with the note row. */
  async create(
    userId: string,
    noteId: string,
  ): Promise<{ readonly key: NoteKey; readonly wrapped: Uint8Array }> {
    const dk = await this.kms.generateDataKey(this.keyId, noteKeyContext(userId, noteId));
    try {
      return { key: new NoteKey(userId, noteId, dk.plaintext), wrapped: dk.wrapped };
    } finally {
      dk.plaintext.fill(0);
    }
  }

  /** Unwraps the stored key; KMS refuses it for any other user, note or purpose. */
  async open(userId: string, noteId: string, wrapped: Uint8Array): Promise<NoteKey> {
    const plain = await this.kms.decrypt(this.keyId, wrapped, noteKeyContext(userId, noteId));
    try {
      return new NoteKey(userId, noteId, plain);
    } finally {
      plain.fill(0);
    }
  }
}
