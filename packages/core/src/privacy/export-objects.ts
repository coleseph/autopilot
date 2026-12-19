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

/** Downloads allowed per export per hour; each one stages a decrypted copy. */
export const EXPORT_DOWNLOADS_PER_HOUR = 5;
/** Seconds after the link dies before its decrypted copy is deleted (clock skew, slow transfers). */
export const EXPORT_DOWNLOAD_CLEANUP_GRACE_SECONDS = 300;

const NONCE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/**
 * A decrypted copy for one download. The worker deletes it once the link has expired; the
 * bucket's `exports-tmp/` lifecycle rule is only the backstop. The nonce is a random UUID.
 */
export const exportTempKey = (userId: string, exportId: string, nonce: string): string => {
  if (!NONCE.test(nonce)) throw new Error('bad export download nonce');
  return `exports-tmp/${userId}/${exportId}/${nonce}.zip`;
};

/** File purposes copied into an export. Browser traces (S3, third-party forms) and exports never are. */
export const EXPORT_FILE_PURPOSES = ['resume', 'writing_sample', 'audio', 'artifact'] as const;

/** FieldRef a DEK-encrypted file object is bound to (same as the API files service). */
export const fileObjectRef = (userId: string, fileId: string) =>
  ({ userId, table: 'files', column: 'object', rowId: fileId }) as const;

/** Archive entry name for a file: id first so names never collide, then a zip-safe display name. */
export function exportFileEntryName(fileId: string, originalFilename: string | null): string {
  const base = (originalFilename ?? '').split(/[\\/]/u).pop() ?? '';
  const safe = base
    .replace(/[^A-Za-z0-9._-]/gu, '_')
    .replace(/^[._]+/u, '')
    .trim()
    .slice(0, 120);
  return `files/${fileId}-${safe === '' ? 'file' : safe}`;
}

/** FieldRef binding the sealed archive to its user and export (AAD), like every DEK ciphertext. */
export const exportArchiveRef = (userId: string, exportId: string) =>
  ({ userId, table: 'export_jobs', column: 'archive', rowId: exportId }) as const;
