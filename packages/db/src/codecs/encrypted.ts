/**
 * Typed codec for DEK-encrypted columns (T-104). `Encrypted<T>` is a
 * ciphertext that decrypts to a T; values are JSON-encoded before encryption,
 * so strings, numbers and structured answers share one path.
 *
 * Get the UserKey from the keyring *before* withUserTx (KMS is I/O); these
 * functions are synchronous and safe inside the transaction.
 */
import type { Ciphertext, FieldRef, UserKey } from '@autopilot/crypto';

declare const plaintextType: unique symbol;
export type Encrypted<T> = Ciphertext & { readonly [plaintextType]?: T };

export function encryptField<T>(key: UserKey, ref: FieldRef, value: T): Encrypted<T> {
  return key.encrypt(ref, JSON.stringify(value));
}

export function decryptField<T>(
  key: UserKey,
  ref: FieldRef,
  ciphertext: Encrypted<T> | Uint8Array,
): T {
  return JSON.parse(key.decryptString(ref, ciphertext)) as T;
}
