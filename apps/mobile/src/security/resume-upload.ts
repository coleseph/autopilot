/**
 * Picking a resume and sending it to the signed upload (T-922 part 3, T-911 R1a). This is the only
 * code that touches the picked file. The picker returns a handle into the user's storage
 * (`copyToCacheDirectory: false`); nothing is copied until the type and size checks pass, and then
 * the copy is a transient `import` file that is deleted on every ending, including a cancel.
 *
 * Nothing here logs a name, path or URL (T-911 R12). The signed URL is used only as the target of
 * one upload task.
 */
import { RESUME_MAX_BYTES, resumeType, type ResumeMeta } from '@autopilot/app-client/experience';
import {
  sweepTransient,
  withTransientFile,
  type TransientDeps,
  type TransientExtension,
} from './transient-file';

/** The signed upload `startImport` hands to the PUT (the shape of app-client's `UploadTarget`). */
export interface UploadTarget {
  readonly fileId: string;
  readonly uploadUrl: string;
  readonly uploadHeaders: Readonly<Record<string, string>>;
}

/** What the system picker handed back: a handle into the user's storage, not a copy. */
export interface RawPick {
  readonly uri: string;
  readonly name: string;
  readonly size: number | null;
  readonly mimeType: string | null;
}

export interface PickedResume {
  readonly uri: string;
  readonly ext: TransientExtension;
  readonly meta: ResumeMeta;
}

export type PickOutcome =
  | { readonly status: 'picked'; readonly file: PickedResume }
  | { readonly status: 'cancelled' }
  | { readonly status: 'refused'; readonly reason: 'type' | 'size' | 'empty' };

/** The upload as this module uses it; the real one is expo-file-system's background task. */
export interface UploadTaskLike {
  uploadAsync(): Promise<{ readonly status: number } | null | undefined>;
  cancelAsync(): Promise<void>;
}

export interface ResumeUploadDeps {
  /** Opens the system picker; null when the person closes it. */
  readonly pick: () => Promise<RawPick | null>;
  /** Copies the picked file into the transient file. */
  readonly copy: (fromUri: string, toUri: string) => Promise<void>;
  /** The real size of the copy on disk, in bytes (a provider can report one size and stream another). */
  readonly sizeOf: (uri: string) => number;
  readonly createTask: (
    target: UploadTarget,
    fileUri: string,
    onProgress: (sent: number, total: number) => void,
  ) => UploadTaskLike;
  readonly transient: TransientDeps;
}

/** Checks a picked file before any byte is read or copied. */
export function checkPick(raw: RawPick): PickOutcome {
  const type = resumeType(raw.name);
  if (type === null) return { status: 'refused', reason: 'type' };
  // The picker's own type, when it gives one, must agree with the name.
  if (
    raw.mimeType !== null &&
    raw.mimeType !== type.contentType &&
    raw.mimeType !== 'application/octet-stream'
  )
    return { status: 'refused', reason: 'type' };
  if (raw.size === null || raw.size <= 0) return { status: 'refused', reason: 'empty' };
  if (raw.size > RESUME_MAX_BYTES) return { status: 'refused', reason: 'size' };
  return {
    status: 'picked',
    file: {
      uri: raw.uri,
      ext: type.ext as TransientExtension,
      meta: { filename: `resume.${type.ext}`, contentType: type.contentType, sizeBytes: raw.size },
    },
  };
}

/** Opens the picker and validates the choice. The filename sent on is fixed: the user's is never sent. */
export async function pickResume(deps: ResumeUploadDeps): Promise<PickOutcome> {
  const raw = await deps.pick();
  return raw === null ? { status: 'cancelled' } : checkPick(raw);
}

/**
 * The PUT for `startImport`: copies the file, protects it for a background upload, uploads it
 * with progress, and deletes the copy on every ending. A failed attempt is retried once, for the
 * app having been in the background.
 */
export function resumePut(
  file: PickedResume,
  deps: ResumeUploadDeps,
  onProgress: (sent: number, total: number) => void,
): (target: UploadTarget) => Promise<boolean> {
  let refused = false;
  const attempt = (target: UploadTarget): Promise<boolean> =>
    withTransientFile(
      'import',
      file.ext,
      async (handle) => {
        await deps.copy(file.uri, handle.uri);
        // The copy must be the size the picker promised and within the limit: a refused copy is
        // deleted with the rest of the file and is never sent or retried.
        const real = deps.sizeOf(handle.uri);
        if (real !== file.meta.sizeBytes || real > RESUME_MAX_BYTES) {
          refused = true;
          return false;
        }
        await handle.protectForUpload();
        const task = deps.createTask(target, handle.uri, onProgress);
        handle.onCancel(() => task.cancelAsync());
        const res = await task.uploadAsync();
        return res !== null && res !== undefined && res.status >= 200 && res.status < 300;
      },
      deps.transient,
    );
  return async (target) => {
    try {
      if (await attempt(target)) return true;
    } catch {
      // Falls through to the one retry.
    }
    return refused ? false : attempt(target);
  };
}

/** Deletes any leftover import copy; called when the Experience screen opens (R1a condition e). */
export function sweepResumeCopies(deps: ResumeUploadDeps): Promise<number> {
  return sweepTransient('screen', deps.transient);
}
