/**
 * The Android data export (T-932 AC 2, T-911 R1a section 1): the archive is written straight into
 * a document in the folder the person picks through the Storage Access Framework, so no file of
 * the app's ever exists. The download is read as a stream and written in slices of at most
 * SAF_CHUNK bytes; only the slice being written is referenced, and it is dropped once written
 * (R1a condition i). A failure or a cancel deletes the half-written document. Nothing about the
 * file, its place or its contents is logged (R12).
 *
 * This file does not touch `<cache>/transient` (that is transient-file.ts, condition j).
 */
import { Directory, FileMode } from 'expo-file-system';
import { fetch as streamingFetch } from 'expo/fetch';

export const SAF_CHUNK = 64 * 1024;

/** A document the person picked a folder for, open for writing. */
export interface SafDocument {
  write(bytes: Uint8Array): Promise<void>;
  close(): void;
  /** Deletes the document; used only when the export did not finish. */
  remove(): void;
}

/** A body read piece by piece, as a stream reader gives it. */
export interface ChunkReader {
  read(): Promise<
    { done: true; value?: Uint8Array | undefined } | { done: false; value: Uint8Array }
  >;
  cancel(): Promise<void>;
}

export interface SafDeps {
  /** Asks for a folder and creates the document in it; null when the person cancels. */
  createDocument(name: string, mime: string): Promise<SafDocument | null>;
  /** Starts the download: a reader over the body, or the HTTP status when it is not 2xx. */
  open(url: string): Promise<ChunkReader | { status: number }>;
}

export type SafOutcome = 'saved' | 'cancelled';

/** Thrown when the download is refused or breaks off; the half-written document is gone. */
export class ExportSaveError extends Error {
  constructor(readonly reason: 'refused' | 'interrupted') {
    super(`The export could not be saved (${reason}).`);
    this.name = 'ExportSaveError';
  }
}

/** Streams `url` into a document in the folder the person picks. */
export async function saveToPickedDocument(
  url: string,
  name: string,
  deps: SafDeps,
): Promise<SafOutcome> {
  // The folder is asked for first: a cancel must not start a download.
  const doc = await deps.createDocument(name, 'application/zip');
  if (doc === null) return 'cancelled';
  await streamInto(url, doc, (u) => deps.open(u));
  return 'saved';
}

/**
 * Streams `url` into `doc` in slices of at most SAF_CHUNK bytes. A non-2xx answer (an expired
 * link's XML error, say) is refused before a byte is written, and any failure removes `doc`.
 * Shared by the Android document and the iOS transient file (data-export.ts).
 */
export async function streamInto(
  url: string,
  doc: SafDocument,
  open: SafDeps['open'],
): Promise<void> {
  let reader: ChunkReader | null = null;
  try {
    const opened = await open(url);
    if ('status' in opened) throw new ExportSaveError('refused');
    reader = opened;
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      for (let at = 0; at < next.value.length; at += SAF_CHUNK) {
        await doc.write(next.value.subarray(at, at + SAF_CHUNK));
      }
    }
    doc.close();
  } catch (error) {
    await reader?.cancel().catch(() => undefined);
    try {
      doc.close();
    } catch {
      // Already closed, or never opened for writing.
    }
    try {
      doc.remove();
    } catch {
      // The provider may refuse; the person still hears the save failed.
    }
    throw error instanceof ExportSaveError ? error : new ExportSaveError('interrupted');
  }
}

/** The real deps: the system folder picker and expo's streaming fetch. */
/**
 * The download, with redirects refused so only the checked host is ever reached, and the
 * status checked before the body is read.
 */
export async function openDownload(url: string): Promise<ChunkReader | { status: number }> {
  const res = await streamingFetch(url, { credentials: 'omit', redirect: 'error' });
  if (!res.ok || res.body === null) return { status: res.status };
  return res.body.getReader();
}

export function expoSafDeps(): SafDeps {
  return {
    async createDocument(name, mime) {
      let dir: Directory;
      try {
        dir = await Directory.pickDirectoryAsync();
      } catch {
        return null;
      }
      const file = dir.createFile(name, mime);
      const handle = file.open(FileMode.WriteOnly);
      return {
        write: (bytes) => handle.writeBytes(bytes),
        close: () => {
          handle.close();
        },
        remove: () => {
          file.delete();
        },
      };
    },
    open: openDownload,
  };
}
