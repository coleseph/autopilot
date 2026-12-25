/**
 * Saving a data export to a place the person picks (T-932 AC 2, docs/design/T-911-R1a.md). The
 * export holds every data class, so no copy of it may stay in the app:
 * - Android writes straight into the picked document (saf-export.ts); no app file exists.
 * - iOS has no way to stream into a picked place. The archive is streamed into one transient
 *   file, the document picker in export mode copies it out, and the file is deleted when the
 *   picker closes, picked or cancelled (transient-file.ts).
 * Both platforms use the same download: the link is checked before anything is fetched,
 * redirects are refused, a non-2xx answer writes nothing, and at most one 64 KB slice is held at
 * a time. Nothing here logs a name, a path or a link.
 */
import { getRandomBytes } from 'expo-crypto';
import { File, FileMode } from 'expo-file-system';
import { Platform } from 'react-native';
import { transientFileNative } from '../../modules/device-key/transient';
import {
  expoSafDeps,
  ExportSaveError,
  openDownload,
  saveToPickedDocument,
  streamInto,
  type SafDeps,
  type SafDocument,
  type SafOutcome,
} from './saf-export';
import {
  expoTransientStore,
  sweepTransient,
  withTransientFile,
  type TransientDeps,
} from './transient-file';

export { ExportSaveError } from './saf-export';
export type ExportOutcome = SafOutcome;

export interface ExportSaverDeps {
  readonly platform: 'ios' | 'android';
  readonly saf: SafDeps;
  readonly transient: TransientDeps;
  /** iOS: streams `url` into the transient file at `uri`, refusing a redirect or non-2xx answer. */
  readonly downloadTo: (url: string, uri: string) => Promise<void>;
  readonly now: () => Date;
}

/** The name the person sees in the picker; it carries no personal data. */
export function exportFileName(now: Date): string {
  return `autopilot-export-${now.toISOString().slice(0, 10)}.zip`;
}

/**
 * Saves the export behind `url` where the person picks. `allowed` is the caller's link check
 * (isExportDownloadUrl with the build's pinned host); a link it refuses is never fetched.
 */
export async function saveExport(
  url: string,
  allowed: (url: string) => boolean,
  deps: ExportSaverDeps,
): Promise<ExportOutcome> {
  if (!allowed(url)) throw new ExportSaveError('refused');
  const name = exportFileName(deps.now());
  if (deps.platform === 'android') return saveToPickedDocument(url, name, deps.saf);
  // Clear anything a crashed earlier attempt left before making a new file (R1a condition d).
  await sweepTransient('screen', deps.transient);
  return withTransientFile(
    'export',
    'zip',
    async (file) => {
      try {
        await deps.downloadTo(url, file.uri);
      } catch (error) {
        throw error instanceof ExportSaveError ? error : new ExportSaveError('interrupted');
      }
      return (await file.exportTo()) ? 'saved' : 'cancelled';
    },
    deps.transient,
  );
}

/** Whether this build can save an export at all (the native picker exists on this platform). */
export function canSaveExport(platform = Platform.OS): boolean {
  if (platform === 'android') return true;
  return platform === 'ios' && transientFileNative?.exportFile !== undefined;
}

/** The transient file as a write target; only the file withTransientFile handed out. */
function transientSink(uri: string): SafDocument {
  const file = new File(uri);
  file.create();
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
}

/** The real deps for this phone. */
export function phoneExportDeps(): ExportSaverDeps {
  const platform = Platform.OS === 'ios' ? 'ios' : 'android';
  return {
    platform,
    saf: expoSafDeps(),
    transient: {
      store: expoTransientStore(),
      randomBytes: (n) => getRandomBytes(n),
      now: () => Date.now(),
      native: transientFileNative,
      platform,
    },
    downloadTo: (url, uri) => streamInto(url, transientSink(uri), openDownload),
    now: () => new Date(),
  };
}
