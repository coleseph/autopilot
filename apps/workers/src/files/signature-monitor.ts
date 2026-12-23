/**
 * Reports the scanner's signature age (T-718). Once a minute it asks clamd for the build time of its
 * signature database and sets `scanner.signature_age_seconds`. It runs on every general task and
 * does not depend on uploads, so a freshclam that stopped shows even on a quiet day. A failed poll
 * sets nothing: the value ages out and `scan-failures` covers an unreachable clamd; a stopped poll shows as missing data, which the stale alarm treats as breaching. A reply with no usable date sets a value above the alarm threshold. Only a
 * number leaves this module; no reply text is logged.
 */
import type { Scanner } from '@autopilot/files';
import { OPS_ALARMS } from '@autopilot/observability/alert-rules';
import { scannerSignatureAge } from './metrics.js';

/**
 * Reported when clamd answers but gives no usable date (the reply changed shape): above the
 * `scanner-signature-stale` threshold, so an age nobody can read pages instead of staying silent.
 */
export const UNKNOWN_SIGNATURE_AGE_SECONDS = OPS_ALARMS.scannerSignatureStaleSeconds + 1;

export const SIGNATURE_POLL_MS = 60_000;

/**
 * One poll. Returns the age in seconds, the sentinel when clamd answered without a date, or null
 * when the scanner has no VERSION or cannot be asked (an unreachable clamd is `scan-failures`).
 * `onUnknown` is told once per such poll; it must log a fixed message, never the reply.
 */
export async function pollSignatureAge(
  scanner: Pick<Scanner, 'signaturesAt'>,
  now: () => number = Date.now,
  onUnknown: () => void = () => undefined,
): Promise<number | null> {
  if (scanner.signaturesAt === undefined) return null;
  let at: Date | null;
  try {
    at = await scanner.signaturesAt();
  } catch {
    return null;
  }
  if (at === null) {
    scannerSignatureAge.set(UNKNOWN_SIGNATURE_AGE_SECONDS, {});
    onUnknown();
    return UNKNOWN_SIGNATURE_AGE_SECONDS;
  }
  const age = Math.max(0, Math.floor((now() - at.getTime()) / 1000));
  scannerSignatureAge.set(age, {});
  return age;
}

/** Starts the poll; the returned function stops it. The timer never keeps the process alive. */
export function startSignatureMonitor(
  scanner: Pick<Scanner, 'signaturesAt'>,
  intervalMs: number = SIGNATURE_POLL_MS,
  onUnknown: () => void = () => undefined,
): () => void {
  if (scanner.signaturesAt === undefined) return () => undefined;
  let busy = false;
  const tick = (): void => {
    if (busy) return;
    busy = true;
    // pollSignatureAge never rejects: it reports nothing for a scanner that cannot be asked.
    pollSignatureAge(scanner, Date.now, onUnknown)
      .catch(() => null)
      .finally(() => {
        busy = false;
      });
  };
  tick();
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  return () => {
    clearInterval(timer);
  };
}
