/**
 * Where the encrypted files of a shared application may be written (T-969 D8): under
 * `shared/<organisation>/<copy>/` and nowhere else, whichever store is behind it.
 */
import type { SharedObjectWriter } from './in-app-prepare.js';

const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const SHARED_KEY = new RegExp(`^shared/${UUID}/${UUID}/${UUID}$`, 'u');

const guard = (key: string): string => {
  if (!SHARED_KEY.test(key)) throw new Error('the shared store writes shared copies only');
  return key;
};

/** Guards any put: S3, the dev directory, and tests. */
export const sharedWriter = (
  put: (objectKey: string, sealed: Uint8Array) => Promise<void>,
): SharedObjectWriter => ({
  put: async (objectKey, sealed) => put(guard(objectKey), sealed),
});
