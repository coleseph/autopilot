/**
 * Practice audio on the phone (T-928 design D6, T-911 R1a). This is the only code that touches an
 * audio file. Every take lives in one directory (the recorder's cache directory below), under a random name with the
 * one extension `m4a`, and the directory is emptied by every trigger below. Nothing here logs a
 * path or a name (T-911 R12), and nothing reads what is in a file: the recorder writes it and the
 * upload reads it by URI.
 */
import { getRandomBytes } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

/**
 * expo-audio decides where a take is written: `<cache>/ExpoAudio/` on iOS and `<cache>/Audio/` on
 * Android, under the `fileName` we give it. The app records nothing else, so that directory is the
 * practice directory (D6 as built: the name is the library's, the ownership and the sweeps ours).
 */
export const RECORDING_DIR_IOS = 'ExpoAudio';
export const RECORDING_DIR_ANDROID = 'Audio';
export const RECORDING_EXTENSION = 'm4a';
const NAME = /^[0-9a-f]{32}\.m4a$/u;

/** Why a file or the whole directory goes (D6). Each one is a test in recording.test.ts. */
export type DeleteTrigger =
  | 'upload_done'
  | 'discarded'
  | 'upload_failed_for_good'
  | 'screen_unmounted'
  | 'sign_out'
  | 'consent_withdrawn'
  | 'launch';

/** The directory as this module uses it: flat, by name. Tests pass a fake. */
export interface RecordingStore {
  ensureDir(): void;
  list(): readonly string[];
  uriOf(name: string): string;
  /** Bytes of one file, or null when it is gone. */
  sizeOf(name: string): number | null;
  remove(name: string): void;
  /** Bytes free on the volume that holds the directory. */
  freeBytes(): number;
}

export interface RecordingDeps {
  readonly store: RecordingStore;
  readonly randomBytes: (n: number) => Uint8Array;
  /** Counts a failed delete by trigger only: no path and no name leave this module. */
  readonly onDeleteFailed?: (trigger: DeleteTrigger) => void;
}

/** A take about to be recorded: where the recorder writes, and its name for later calls. */
export interface RecordingTarget {
  readonly name: string;
  readonly uri: string;
}

/** The name for a new file: 16 random bytes in hex and the one extension, never the user's. */
export function recordingName(randomBytes: (n: number) => Uint8Array): string {
  const bytes = randomBytes(16);
  let hex = '';
  for (const b of bytes) hex += b.toString(16).padStart(2, '0');
  return `${hex}.${RECORDING_EXTENSION}`;
}

export function isRecordingName(name: string): boolean {
  return NAME.test(name);
}

/** A fresh, empty target in the directory. The directory is made if it is missing. */
export function newRecordingTarget(deps: RecordingDeps): RecordingTarget {
  deps.store.ensureDir();
  const name = recordingName(deps.randomBytes);
  return { name, uri: deps.store.uriOf(name) };
}

export function recordingBytes(name: string, deps: RecordingDeps): number | null {
  return deps.store.sizeOf(name);
}

export function freeRecordingBytes(deps: RecordingDeps): number {
  return deps.store.freeBytes();
}

/** Deletes one file. Returns false if it could not be removed (the caller says so on screen). */
export function removeRecording(
  name: string,
  trigger: DeleteTrigger,
  deps: RecordingDeps,
): boolean {
  // Only a name this module made is removed by name; the sweep deletes anything it lists.
  if (!isRecordingName(name)) {
    deps.onDeleteFailed?.(trigger);
    return false;
  }
  try {
    deps.store.remove(name);
    return true;
  } catch {
    deps.onDeleteFailed?.(trigger);
    return false;
  }
}

/**
 * Empties the directory, whatever is in it and whatever it is called (D6). At launch this runs
 * before any screen renders, so a crash or a kill leaves nothing. Returns how many files went.
 */
export function sweepRecordings(trigger: DeleteTrigger, deps: RecordingDeps): number {
  deps.store.ensureDir();
  let deleted = 0;
  for (const name of deps.store.list()) {
    try {
      deps.store.remove(name);
      deleted += 1;
    } catch {
      deps.onDeleteFailed?.(trigger);
    }
  }
  return deleted;
}

/** The real store: the recorder's cache directory through expo-file-system. Used only by this module. */
export function expoRecordingStore(os: 'ios' | 'android'): RecordingStore {
  const dir = new Directory(Paths.cache, os === 'ios' ? RECORDING_DIR_IOS : RECORDING_DIR_ANDROID);
  return {
    ensureDir() {
      if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
    },
    list() {
      if (!dir.exists) return [];
      return dir.list().map((e) => e.name);
    },
    uriOf(name) {
      return new File(dir, name).uri;
    },
    sizeOf(name) {
      const f = new File(dir, name);
      return f.exists ? f.size : null;
    },
    remove(name) {
      const f = new File(dir, name);
      if (f.exists) {
        f.delete();
        return;
      }
      const d = new Directory(dir, name);
      if (d.exists) d.delete();
    },
    freeBytes() {
      return Paths.availableDiskSpace;
    },
  };
}

/** The app's one set of deps: the real directory and the platform random source. */
export function appRecordingDeps(): RecordingDeps {
  return {
    store: expoRecordingStore(Platform.OS === 'ios' ? 'ios' : 'android'),
    randomBytes: getRandomBytes,
  };
}

/**
 * Empties the practice directory with the real store. Called at launch before any screen renders
 * and when the session ends; never throws, so a failed sweep cannot block start-up or sign-out.
 */
export function sweepPracticeRecordings(trigger: 'launch' | 'sign_out'): void {
  try {
    sweepRecordings(trigger, appRecordingDeps());
  } catch {
    // The directory may not be readable yet; the next launch sweeps again.
  }
}

/** The bytes of one take, for the upload. The caller deletes the file when the upload ends (D6). */
export function readRecordingBytes(uri: string): Promise<Uint8Array> {
  return new File(uri).bytes();
}
