/**
 * Shared column builders (T-101).
 *
 * - Primary keys are UUID v7, generated in the database (`uuid_generate_v7()`,
 *   created by the prelude migration) so raw SQL inserts get the same ids.
 * - `ciphertext` columns hold AES-256-GCM output (doc 05 section 3). The column
 *   type is `bytea` and the TypeScript type is a branded `Ciphertext`, so a
 *   plaintext string can never be written to an `enc_*` column by accident.
 *   Only packages/crypto (T-104) creates `Ciphertext` values.
 * - `hmac` columns hold keyed hashes (flag H); never plaintext.
 */
import { sql } from 'drizzle-orm';
import { customType, timestamp, uuid } from 'drizzle-orm/pg-core';

import type { Ciphertext, WrappedKey } from '@autopilot/crypto';

export type { Ciphertext, WrappedKey };

declare const hmacBrand: unique symbol;
/** Keyed hash bytes (HMAC-SHA-256 with the server pepper). */
export type Hmac = Uint8Array & { readonly [hmacBrand]: true };

/** Voyage 4-lite output dimension (ADR-0009); the model is stored with each vector. */
export const EMBEDDING_DIMENSIONS = 1024;

export const TZ = { withTimezone: true, mode: 'date' } as const;

const bytea = <T extends Uint8Array>() =>
  customType<{ data: T; driverData: Buffer }>({
    dataType: () => 'bytea',
    toDriver: (value) => Buffer.from(value.buffer, value.byteOffset, value.byteLength),
    fromDriver: (value) => new Uint8Array(value) as T,
  });

/** An `enc_*` column (flags E or K), written only with packages/crypto output. */
export function ciphertext(name: string) {
  if (!name.startsWith('enc_')) throw new Error(`ciphertext column ${name} must be named enc_*`);
  return bytea<Ciphertext>()(name);
}

/**
 * A key wrapped by KMS (flag K): users.wrapped_dek (the user's DEK) and resume_imports.wrapped_key
 * (a per-import staging key under the import CMK).
 */
export function wrappedKey(name: 'wrapped_dek' | 'wrapped_key') {
  return bytea<WrappedKey>()(name);
}

/** A random secret kept as bytes (user_audit_salts.salt): never a ciphertext or a hash of something else. */
export function saltBytes(name: 'salt') {
  return bytea<Uint8Array>()(name);
}

/** A keyed-hash column (flag H). */
export function hmac(name: string) {
  return bytea<Hmac>()(name);
}

export function pk() {
  return uuid('id')
    .primaryKey()
    .default(sql`uuid_generate_v7()`);
}

export function timestamps() {
  return {
    createdAt: timestamp('created_at', TZ).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', TZ).notNull().defaultNow(),
  };
}
