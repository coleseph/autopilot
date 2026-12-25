/**
 * The first-run marker (T-910 section 7): a file in the app's own container, deleted on
 * uninstall while the iOS Keychain is not. It lives in the cache directory, which the OS keeps out
 * of every backup (Library/Caches on iOS, cacheDir on Android), so a restore can never bring it
 * back and make a reinstall look like a first run already handled. expo-file-system has no API for
 * NSURLIsExcludedFromBackupKey, and this needs none.
 *
 * The cost: the OS may purge the cache when storage is low, or the user may clear it. That reads
 * as a reinstall, so the app wipes and asks for sign-in again. It fails safe: no old token is sent.
 *
 * The file holds only the fixed text `1` (T-911 R1 lists it with that reason).
 */
import { File, Paths } from 'expo-file-system';
import type { FirstRun } from '../session/ports';

export const MARKER_NAME = '.installed';
export const MARKER_TEXT = '1';

export function markerFile(): File {
  return new File(Paths.cache, MARKER_NAME);
}

export function fileFirstRun(file: () => File = markerFile): FirstRun {
  return {
    isMarked(): Promise<boolean> {
      return Promise.resolve(file().exists);
    },
    async mark(): Promise<void> {
      const f = file();
      if (!f.exists) f.create();
      await f.write(MARKER_TEXT);
    },
  };
}
