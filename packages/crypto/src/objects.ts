/**
 * S3 object keys and signed URLs (T-104). Every object a user owns lives under
 * `users/<user_id>/<purpose>/<file_id>`; nothing user-supplied (file names)
 * ever reaches the key. A signed URL is issued only after the namespace check
 * and the caller's ownership check (files row via RLS), and lives at most
 * 10 minutes.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export const OBJECT_PURPOSES = [
  'resume',
  'writing_sample',
  'audio',
  'artifact',
  'trace',
  'export',
] as const;
export type ObjectPurpose = (typeof OBJECT_PURPOSES)[number];

export const MAX_SIGNED_URL_SECONDS = 600;

export class ObjectAccessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ObjectAccessError';
  }
}

export function objectKeyFor(userId: string, purpose: ObjectPurpose, fileId: string): string {
  if (!UUID.test(userId) || !UUID.test(fileId))
    throw new ObjectAccessError('user and file ids must be UUIDs');
  if (!OBJECT_PURPOSES.includes(purpose)) throw new ObjectAccessError(`unknown purpose ${purpose}`);
  return `users/${userId}/${purpose}/${fileId}`;
}

/** True only for a well-formed key inside this user's namespace. */
export function isOwnObjectKey(userId: string, objectKey: string): boolean {
  const parts = objectKey.split('/');
  if (parts.length !== 4 || parts[0] !== 'users' || parts[1] !== userId) return false;
  const [, , purpose, fileId] = parts;
  return (
    OBJECT_PURPOSES.includes(purpose as ObjectPurpose) &&
    UUID.test(fileId ?? '') &&
    UUID.test(userId)
  );
}

export interface SignedUrlDeps {
  /** S3 presigner (GetObject/PutObject), injected by the app. */
  presign(objectKey: string, method: 'GET' | 'PUT', expiresInSeconds: number): Promise<string>;
  /** Ownership check against the files table, run under the user's RLS scope. */
  ownsObject(userId: string, objectKey: string): Promise<boolean>;
}

export function createSignedUrlService(deps: SignedUrlDeps, ttlSeconds = 300) {
  if (ttlSeconds < 1 || ttlSeconds > MAX_SIGNED_URL_SECONDS) {
    throw new ObjectAccessError(`signed URL lifetime must be 1..${MAX_SIGNED_URL_SECONDS}s`);
  }
  const issue = async (userId: string, objectKey: string, method: 'GET' | 'PUT') => {
    if (!isOwnObjectKey(userId, objectKey))
      throw new ObjectAccessError('object is outside the user namespace');
    if (!(await deps.ownsObject(userId, objectKey)))
      throw new ObjectAccessError('object not owned by user');
    return deps.presign(objectKey, method, ttlSeconds);
  };
  return Object.freeze({
    downloadUrl: (userId: string, objectKey: string) => issue(userId, objectKey, 'GET'),
    uploadUrl: (userId: string, objectKey: string) => issue(userId, objectKey, 'PUT'),
  });
}
