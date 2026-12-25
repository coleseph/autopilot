/**
 * The native face of the short-lived user files (T-911 R1a). Every call refuses a URI outside the
 * transient directory. src/security/transient-file.ts is the only importer (lint).
 */
import { requireOptionalNativeModule } from 'expo';

export interface TransientFileNative {
  /** iOS: the upload file gets CompleteUnlessOpen. Android: a no-op. */
  protectUnlessOpen(uri: string): Promise<void>;
  /** iOS: resolves when the share sheet closes. Android: resolves once the chooser is shown. */
  share(uri: string, mime: string): Promise<void>;
  /** Android: drops the read grant on the file's content URI. iOS: a no-op. */
  revoke(uri: string): Promise<void>;
}

/** Null where the native module is not built in (Expo Go, jest). */
export const transientFileNative =
  requireOptionalNativeModule<TransientFileNative>('TransientFile');
