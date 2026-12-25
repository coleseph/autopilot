/**
 * Waits for an upload's malware scan (T-716), moved from apps/web/src/lib/file-scan.ts. The server
 * answers `files.complete` with `pending` at once and a worker scans off the request path, so the
 * caller polls `files.get`: 250 ms, doubling to 2 s, for at most 90 s. Only `clean` passes; a
 * quarantined file or a scan still running at the deadline throws, so a caller never uses a file
 * that was not scanned clean. The clock is required (no ambient time in this package).
 */
import {
  callRoute,
  filesComplete,
  filesCreateUpload,
  filesGet,
  type ClientOptions,
  type UploadPurpose,
} from '@autopilot/contracts';

export const SCAN_FIRST_DELAY_MS = 250;
export const SCAN_MAX_DELAY_MS = 2_000;
export const SCAN_DEADLINE_MS = 90_000;

export class FileNotCleanError extends Error {
  constructor(readonly reason: 'quarantined' | 'timeout') {
    super(reason === 'timeout' ? 'still checking your file' : 'file did not pass the check');
    this.name = 'FileNotCleanError';
  }
}

export interface Clock {
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
}

export async function waitForCleanFile(
  opts: ClientOptions,
  fileId: string,
  clock: Clock,
): Promise<void> {
  const started = clock.now();
  let delay = SCAN_FIRST_DELAY_MS;
  for (;;) {
    const file = await callRoute(filesGet, { params: { id: fileId } }, opts);
    if (file.status === 'clean') return;
    if (file.status === 'quarantined') throw new FileNotCleanError('quarantined');
    if (clock.now() - started + delay > SCAN_DEADLINE_MS) throw new FileNotCleanError('timeout');
    await clock.sleep(delay);
    delay = Math.min(delay * 2, SCAN_MAX_DELAY_MS);
  }
}

export interface UploadTarget {
  readonly fileId: string;
  readonly uploadUrl: string;
  /** Headers the PUT must carry (the presign's own, never credentials). */
  readonly uploadHeaders: Readonly<Record<string, string>>;
}

export interface UploadInput {
  readonly meta: {
    readonly purpose: UploadPurpose;
    readonly filename: string;
    readonly contentType: string;
    readonly sizeBytes: number;
  };
  /**
   * Sends the bytes to the presigned URL. It must never add credentials. On web this is a fetch of
   * a Blob; on the phone a native file upload. Returns true when the store accepted the bytes.
   */
  readonly put: (target: UploadTarget) => Promise<boolean>;
}

/** files.createUpload, the caller's put, files.complete, then wait for a clean scan. */
export async function uploadFile(
  opts: ClientOptions,
  input: UploadInput,
  clock: Clock,
): Promise<string> {
  const up = await callRoute(filesCreateUpload, { body: input.meta }, opts);
  const stored = await input.put({
    fileId: up.fileId,
    uploadUrl: up.uploadUrl,
    uploadHeaders: up.uploadHeaders,
  });
  if (!stored) throw new Error('upload failed');
  await callRoute(filesComplete, { params: { id: up.fileId } }, opts);
  await waitForCleanFile(opts, up.fileId, clock);
  return up.fileId;
}
