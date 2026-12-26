/**
 * Short-lived user files (T-911 R1a, docs/design/T-911-R1a.md). Only three kinds may exist: a
 * resume being imported (T-922), a resume opened or shared (T-919), and a data export on its way to
 * where the person saves it (T-932, iOS only). Every one lives in `<cache>/transient/` under a
 * random name, is deleted when its work ends, and is swept at start-up, when a screen opens and when
 * the session ends. Nothing else in the app writes to this directory (R1a condition j), and no
 * path or name is logged (R12).
 */
import { Directory, File, Paths } from 'expo-file-system';
import type { TransientFileNative } from '../../modules/device-key/transient';

export type TransientKind = 'import' | 'download' | 'export';

/** The only extensions a transient file may carry (R1a condition a). */
export const TRANSIENT_EXTENSIONS = ['pdf', 'docx', 'zip'] as const;
export type TransientExtension = (typeof TRANSIENT_EXTENSIONS)[number];

/** No transient file outlives this, whatever its screen is doing (R1a condition e). */
export const TRANSIENT_MAX_AGE_MS = 15 * 60_000;

export const TRANSIENT_DIR = 'transient';
const NAME = /^[0-9a-f]{32}\.(pdf|docx|zip)$/u;

/** The file system as this module uses it: one directory, flat, by name. Tests pass a fake. */
export interface TransientStore {
  ensureDir(): void;
  list(): readonly string[];
  uriOf(name: string): string;
  remove(name: string): void;
}

export interface TransientDeps {
  readonly store: TransientStore;
  readonly randomBytes: (n: number) => Uint8Array;
  readonly now: () => number;
  /** Counts a failed delete by kind only (no path, no name). */
  readonly onDeleteFailed?: (kind: TransientKind) => void;
  /** The native share, revoke and protection calls; null where the module is not built in. */
  readonly native?: TransientFileNative | null;
  readonly platform?: 'ios' | 'android';
}

/** What the caller gets: the URI to hand to a native API, and a place to register a cancel. */
export interface TransientHandle {
  readonly uri: string;
  readonly kind: TransientKind;
  /**
   * Registers how to stop the native work reading this file (an upload task's cancel). A sweep
   * calls it, and waits for it, before deleting a file that is still in use (R1a condition d).
   */
  onCancel(cancel: () => Promise<void>): void;
  /** iOS: this file alone gets CompleteUnlessOpen, for a background PUT (R1a condition f). */
  protectForUpload(): Promise<void>;
  /**
   * Opens the system share sheet on this file (R1a condition h). iOS resolves when the sheet
   * closes, and the file is deleted as usual. Android cannot tell when the receiver has read the
   * URI, so the file and its one read grant are kept until a sweep revokes and deletes them; the
   * 15-minute sweep is the real bound.
   */
  share(mime: string): Promise<void>;
  /**
   * iOS only: the document picker in export mode copies this file to where the person picks, and
   * resolves when the picker closes, after which the file is deleted as usual (T-932): true when
   * a place was picked, false when cancelled. Android never needs it: its export writes to the
   * picked document directly (saf-export.ts).
   */
  exportTo(): Promise<boolean>;
}

/** Thrown when the file could not be deleted after its work: the screen must say so. */
export class TransientCleanupError extends Error {
  readonly kind: TransientKind;
  constructor(kind: TransientKind) {
    super(`A temporary ${kind} file could not be removed.`);
    this.name = 'TransientCleanupError';
    this.kind = kind;
  }
}

interface Live {
  readonly kind: TransientKind;
  readonly createdAt: number;
  cancel: (() => Promise<void>) | null;
  gone: boolean;
  /** Shared on Android: kept, with its grant, until a sweep revokes and deletes it. */
  held: boolean;
}

const live = new Map<string, Live>();

/** The name for a new file: 16 random bytes in hex and an allow-listed extension, never the user's. */
export function transientName(
  ext: TransientExtension,
  randomBytes: (n: number) => Uint8Array,
): string {
  if (!TRANSIENT_EXTENSIONS.includes(ext)) throw new Error('Refused extension.');
  const bytes = randomBytes(16);
  if (bytes.length !== 16) throw new Error('Random source returned the wrong length.');
  return `${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}.${ext}`;
}

async function removeQuietly(
  deps: TransientDeps,
  name: string,
  kind: TransientKind,
): Promise<boolean> {
  try {
    // A grant must not outlive its file: revoke first, so a receiver can never open a new file
    // that reuses the URI (R1a condition h). A failed revoke is not a reason to keep the file.
    await deps.native?.revoke(deps.store.uriOf(name));
  } catch {
    // Nothing granted, or the platform has nothing to revoke.
  }
  try {
    deps.store.remove(name);
    return true;
  } catch {
    deps.onDeleteFailed?.(kind);
    return false;
  }
}

/**
 * Runs `fn` with a fresh transient file and deletes the file afterwards, on every ending: success,
 * a thrown error, a cancel or a refusal (R1a condition c). The file does not exist until `fn`
 * writes it; `fn` writes only after its own size, type or hash checks pass (condition b).
 */
export async function withTransientFile<T>(
  kind: TransientKind,
  ext: TransientExtension,
  fn: (file: TransientHandle) => Promise<T>,
  deps: TransientDeps,
): Promise<T> {
  deps.store.ensureDir();
  const name = transientName(ext, deps.randomBytes);
  const entry: Live = { kind, createdAt: deps.now(), cancel: null, gone: false, held: false };
  live.set(name, entry);
  const handle: TransientHandle = {
    uri: deps.store.uriOf(name),
    kind,
    onCancel(cancel) {
      entry.cancel = cancel;
    },
    async protectForUpload() {
      if (deps.platform === 'ios') await requireNative(deps).protectUnlessOpen(handle.uri);
    },
    async share(mime) {
      await requireNative(deps).share(handle.uri, mime);
      if (deps.platform === 'android') entry.held = true;
    },
    async exportTo() {
      const native = requireNative(deps);
      if (deps.platform !== 'ios' || native.exportFile === undefined) {
        throw new Error('Not available here.');
      }
      return native.exportFile(handle.uri);
    },
  };
  let result: { value: T } | { error: unknown };
  try {
    result = { value: await fn(handle) };
  } catch (error) {
    result = { error };
  }
  if (entry.held && !entry.gone) {
    // Android share: the sweep owns it from here (revoke, then delete, by 15 minutes at most).
    entry.cancel = null;
  } else {
    live.delete(name);
    // A file left behind outranks fn's own result: the screen must say it could not be removed.
    if (!entry.gone && !(await removeQuietly(deps, name, kind))) {
      throw new TransientCleanupError(kind);
    }
  }
  if ('error' in result) throw result.error;
  return result.value;
}

export type SweepReason = 'start' | 'screen' | 'session_end';

/**
 * Empties the directory (R1a condition d). At start-up and at the session's end every file goes,
 * after any registered native work on it is cancelled. When a screen opens, a file still in use by
 * this process survives until it is older than TRANSIENT_MAX_AGE_MS; then its work is cancelled
 * first and the file is deleted too. Anything not in use, of any age or name, is deleted.
 */
export async function sweepTransient(reason: SweepReason, deps: TransientDeps): Promise<number> {
  deps.store.ensureDir();
  const now = deps.now();
  let deleted = 0;
  for (const name of deps.store.list()) {
    const entry = live.get(name);
    if (entry !== undefined) {
      const expired = now - entry.createdAt >= TRANSIENT_MAX_AGE_MS;
      if (reason === 'screen' && !expired) continue;
      if (entry.cancel !== null) {
        try {
          await entry.cancel();
        } catch {
          // The work may already be over; the file still goes.
        }
      }
    }
    // Marked gone only once it really is: if this delete fails, the owning call deletes again and
    // throws TransientCleanupError, so the screen still hears about it (R1a condition c).
    if (await removeQuietly(deps, name, entry?.kind ?? 'import')) {
      if (entry !== undefined) {
        entry.gone = true;
        if (entry.held) live.delete(name);
      }
      deleted += 1;
    }
  }
  return deleted;
}

function requireNative(deps: TransientDeps): TransientFileNative {
  if (deps.native === undefined || deps.native === null) throw new Error('Not available here.');
  return deps.native;
}

/** Whether a name is one this module made (tests and the leak check use it). */
export function isTransientName(name: string): boolean {
  return NAME.test(name);
}

/** The real store: `<cache>/transient/` through expo-file-system. Used only by this module. */
export function expoTransientStore(): TransientStore {
  const dir = new Directory(Paths.cache, TRANSIENT_DIR);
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
    remove(name) {
      const f = new File(dir, name);
      if (f.exists) {
        f.delete();
        return;
      }
      const d = new Directory(dir, name);
      if (d.exists) d.delete();
    },
  };
}

/** Test seam: forget every in-use file (a fresh process). */
export function resetTransientForTests(): void {
  live.clear();
}
