/**
 * Where an export archive lives and what its ciphertext is bound to (T-210 design 2.1). Shared by
 * the worker that seals the archive and the API that opens it for download, so the two cannot drift.
 */

/** Days a ready archive is kept before it is deleted. */
export const EXPORT_TTL_DAYS = 7;
/** Lifetime of a download link (S1). */
export const EXPORT_DOWNLOAD_TTL_SECONDS = 600;

export const exportObjectKey = (userId: string, exportId: string): string =>
  `exports/${userId}/${exportId}.zip.enc`;

/** A decrypted copy for one download; the bucket's `exports-tmp/` lifecycle rule removes it after a day. */
export const exportTempKey = (userId: string, exportId: string, nonce: string): string =>
  `exports-tmp/${userId}/${exportId}/${nonce}.zip`;

/** FieldRef binding the sealed archive to its user and export (AAD), like every DEK ciphertext. */
export const exportArchiveRef = (userId: string, exportId: string) =>
  ({ userId, table: 'export_jobs', column: 'archive', rowId: exportId }) as const;
