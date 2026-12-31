/**
 * Ciphertext envelope, format v1 (T-104, TM-KEY-01).
 *
 *   offset 0  'A' 'P'          magic
 *          2  0x01             format version
 *          3  alg              0x01 AES-256-GCM with the user's DEK
 *                              0x02 KMS direct (dedicated credentials key, flag K)
 *                              0x03 AES-256-GCM with a per-import staging key (resume import,
 *                                   wrapped by the import CMK; ADR-0026 amendment)
 *                              0x04 AES-256-GCM with a visitor's key, which exists only in the
 *                                   shared key store (T-863)
 *                              0x05 AES-256-GCM with the key of one copy an employer holds, wrapped by
 *                                   the shared-copies CMK (T-969)
 *          4  key version      uint16 big-endian (users.dek_version for alg 0x01)
 *          6  body             alg 0x01, 0x03 to 0x05: 12-byte IV || ciphertext || 16-byte tag
 *                              alg 0x02: KMS ciphertext blob
 *
 * The 6-byte header is part of the associated data, so the algorithm and key
 * version cannot be altered without failing authentication. The rest of the
 * AAD binds the value to its user, table, column and row (see `aadFor`), so a
 * ciphertext moved to another row, column or user does not decrypt.
 */
export const MAGIC_0 = 0x41;
export const MAGIC_1 = 0x50;
export const FORMAT_V1 = 0x01;
export const HEADER_BYTES = 6;

export const Alg = {
  AES_256_GCM_DEK: 0x01,
  KMS_DIRECT: 0x02,
  AES_256_GCM_STAGING: 0x03,
  AES_256_GCM_GUEST: 0x04,
  AES_256_GCM_SHARED: 0x05,
} as const;
export type AlgId = (typeof Alg)[keyof typeof Alg];

declare const ciphertextBrand: unique symbol;
/** Bytes produced by this package. Not constructible from a string or plain bytes by callers. */
export type Ciphertext = Uint8Array & { readonly [ciphertextBrand]: true };

/** Where an encrypted value lives. Every part is bound into the AAD. */
export interface FieldRef {
  readonly userId: string;
  readonly table: string;
  readonly column: string;
  readonly rowId: string;
}

export class CiphertextFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CiphertextFormatError';
  }
}

export interface Header {
  readonly alg: AlgId;
  readonly keyVersion: number;
}

export function encodeHeader(alg: AlgId, keyVersion: number): Uint8Array {
  if (!Number.isInteger(keyVersion) || keyVersion < 1 || keyVersion > 0xffff) {
    throw new CiphertextFormatError(`key version ${keyVersion} out of range`);
  }
  return Uint8Array.of(MAGIC_0, MAGIC_1, FORMAT_V1, alg, keyVersion >> 8, keyVersion & 0xff);
}

export function decodeHeader(bytes: Uint8Array): Header {
  if (bytes.length < HEADER_BYTES || bytes[0] !== MAGIC_0 || bytes[1] !== MAGIC_1) {
    throw new CiphertextFormatError('not an Autopilot ciphertext');
  }
  if (bytes[2] !== FORMAT_V1)
    throw new CiphertextFormatError(`unsupported format version ${String(bytes[2])}`);
  const alg = bytes[3];
  if (
    alg !== Alg.AES_256_GCM_DEK &&
    alg !== Alg.KMS_DIRECT &&
    alg !== Alg.AES_256_GCM_STAGING &&
    alg !== Alg.AES_256_GCM_GUEST &&
    alg !== Alg.AES_256_GCM_SHARED
  ) {
    throw new CiphertextFormatError(`unsupported algorithm ${String(alg)}`);
  }
  return { alg, keyVersion: ((bytes[4] ?? 0) << 8) | (bytes[5] ?? 0) };
}

const IDENT = /^[a-z][a-z0-9_]{0,62}$/;
const ROW = /^[0-9A-Za-z_-]{1,64}$/;

function assertRef(ref: FieldRef): void {
  if (!IDENT.test(ref.table) || !IDENT.test(ref.column))
    throw new CiphertextFormatError('bad table or column name');
  if (!ROW.test(ref.rowId) || !ROW.test(ref.userId))
    throw new CiphertextFormatError('bad row or user id');
}

/** AAD = header || "autopilot/v1" NUL user NUL table NUL column NUL row. */
export function aadFor(header: Uint8Array, ref: FieldRef): Uint8Array {
  assertRef(ref);
  const tail = new TextEncoder().encode(
    ['autopilot/v1', ref.userId, ref.table, ref.column, ref.rowId].join('\0'),
  );
  const out = new Uint8Array(header.length + tail.length);
  out.set(header, 0);
  out.set(tail, header.length);
  return out;
}

/** The KMS encryption context for a field (flag K values). */
export function kmsContextFor(ref: FieldRef): Record<string, string> {
  assertRef(ref);
  return { user_id: ref.userId, table: ref.table, column: ref.column, row_id: ref.rowId };
}

export function brand(bytes: Uint8Array): Ciphertext {
  return bytes as Ciphertext;
}
