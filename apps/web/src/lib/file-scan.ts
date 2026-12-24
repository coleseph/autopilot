/**
 * Waits for an upload's malware scan (T-716). The logic moved to the shared client package
 * (T-904, packages/app-client/src/files.ts); this shim keeps web's import path and supplies the
 * real clock, which the package no longer reaches for itself.
 */
import { waitForCleanFile as wait, type Clock } from '@autopilot/app-client';
import type { ClientOptions } from '@autopilot/contracts';

export {
  FileNotCleanError,
  SCAN_DEADLINE_MS,
  SCAN_FIRST_DELAY_MS,
  SCAN_MAX_DELAY_MS,
} from '@autopilot/app-client';

export function waitForCleanFile(
  opts: ClientOptions,
  fileId: string,
  clock: Partial<Clock> = {},
): Promise<void> {
  return wait(opts, fileId, {
    now: clock.now ?? Date.now,
    sleep: clock.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))),
  });
}
