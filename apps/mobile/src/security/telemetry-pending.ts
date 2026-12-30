/**
 * The one pending crash (T-936 D5): a fatal JavaScript crash kills the process before a request can
 * finish, so the event waits in one small file until the next launch sends it. It holds only the
 * contract's S0 numbers and enums (no message, name or path, D4), so it is outside T-911 R1, which
 * covers S1 to S3. It lives in the cache directory, which is not backed up (iOS) and Android
 * backups are off (T-911 R8).
 * - one record, overwritten, at most 4 KB, written only after it parses with the contract;
 * - read once: taking it deletes it, whether or not it parses, so a bad file never loops; a file
 *   that cannot be read at all (the phone is locked) is left for the next launch.
 */
import { File, Paths } from 'expo-file-system';
import { AppCrashEvent } from '@autopilot/contracts';
import type { z } from 'zod';

export const PENDING_NAME = 'telemetry-pending.json';
export const PENDING_MAX_BYTES = 4096;

type Crash = z.infer<typeof AppCrashEvent>;

export function pendingFile(): File {
  return new File(Paths.cache, PENDING_NAME);
}

/** Keeps the crash for the next launch. Synchronous: the process may be gone a moment later. */
export function savePendingCrash(event: Crash, file: () => File = pendingFile): boolean {
  const parsed = AppCrashEvent.safeParse(event);
  if (!parsed.success) return false;
  const text = JSON.stringify(parsed.data);
  if (text.length > PENDING_MAX_BYTES) return false;
  const f = file();
  if (!f.exists) f.create();
  f.writeSync(text);
  return true;
}

/** The crash from the last session, marked `restarted`, or null. The file is gone afterwards. */
export function takePendingCrash(file: () => File = pendingFile): Crash | null {
  const f = file();
  if (!f.exists) return null;
  let text: string;
  try {
    text = f.textSync();
  } catch {
    // Unreadable, not damaged: under iOS data protection a background launch while the phone is
    // locked cannot read the file (T-911 R1a f). Keep it for the next launch.
    return null;
  }
  try {
    f.delete();
  } catch {
    // Already gone; the next save overwrites whatever is left.
  }
  if (text.length > PENDING_MAX_BYTES) return null;
  try {
    const parsed = AppCrashEvent.safeParse(JSON.parse(text));
    return parsed.success ? { ...parsed.data, restarted: true } : null;
  } catch {
    return null;
  }
}
