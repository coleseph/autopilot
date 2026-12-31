/**
 * The key of one visitor without an account (T-863, docs/design/T-863.md D1). It exists only in the
 * shared key store, with an expiry, and never in the database in any form, so a backup holds sealed
 * text that nobody can open. No KMS: there is nothing to wrap, because nothing is kept.
 *
 * A visitor's ciphertext carries its own algorithm id (0x04): a user's key never opens it, and a
 * visitor's key never opens a user's data.
 */
import { randomBytes } from 'node:crypto';
import { Alg, type AlgId } from './format.js';
import { UserKey } from './user-key.js';

export const GUEST_KEY_BYTES = 32;

/** Same field API as a user key; `userId` in the field reference is the guest's id. */
export class GuestKey extends UserKey {
  constructor(guestId: string, key: Uint8Array) {
    super(guestId, 1, key);
  }

  protected override get alg(): AlgId {
    return Alg.AES_256_GCM_GUEST;
  }
}

export const newGuestKeyBytes = (): Uint8Array => new Uint8Array(randomBytes(GUEST_KEY_BYTES));
