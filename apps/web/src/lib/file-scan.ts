/**
 * Waits for an upload's malware scan (T-716). `files.complete` answers `pending` at once and a
 * worker scans off the request path, so the server action polls `files.get`: 250 ms, doubling to
 * 2 s, for at most 90 s. Only `clean` passes; a quarantined file or a scan that is still running
 * at the deadline throws, so a caller never uses a file that was not scanned clean.
 */
import { callRoute, filesGet, type ClientOptions } from '@autopilot/contracts';

export const SCAN_FIRST_DELAY_MS = 250;
export const SCAN_MAX_DELAY_MS = 2_000;
export const SCAN_DEADLINE_MS = 90_000;

export class FileNotCleanError extends Error {
  constructor(readonly reason: 'quarantined' | 'timeout') {
    super(reason === 'timeout' ? 'still checking your file' : 'file did not pass the check');
    this.name = 'FileNotCleanError';
  }
}

export async function waitForCleanFile(
  opts: ClientOptions,
  fileId: string,
  clock: {
    readonly sleep?: (ms: number) => Promise<void>;
    readonly now?: () => number;
  } = {},
): Promise<void> {
  const sleep = clock.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = clock.now ?? Date.now;
  const started = now();
  let delay = SCAN_FIRST_DELAY_MS;
  for (;;) {
    const file = await callRoute(filesGet, { params: { id: fileId } }, opts);
    if (file.status === 'clean') return;
    if (file.status === 'quarantined') throw new FileNotCleanError('quarantined');
    if (now() - started + delay > SCAN_DEADLINE_MS) throw new FileNotCleanError('timeout');
    await sleep(delay);
    delay = Math.min(delay * 2, SCAN_MAX_DELAY_MS);
  }
}
