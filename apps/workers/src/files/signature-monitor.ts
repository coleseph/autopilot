/**
 * Reports the scanner's signature age (T-718). Once a minute it asks clamd for the build time of its
 * signature database and sets `scanner.signature_age_seconds`. It runs on every general task and
 * does not depend on uploads, so a freshclam that stopped shows even on a quiet day. A failed poll
 * sets nothing: the value ages out and the `scan-failures` alarm covers an unreachable clamd. Only a
 * number leaves this module; no reply text is logged.
 */
import type { Scanner } from '@autopilot/files';
import { scannerSignatureAge } from './metrics.js';

export const SIGNATURE_POLL_MS = 60_000;

/** One poll. Returns the age in seconds, or null when the scanner reports none or cannot be asked. */
export async function pollSignatureAge(
  scanner: Pick<Scanner, 'signaturesAt'>,
  now: () => number = Date.now,
): Promise<number | null> {
  if (scanner.signaturesAt === undefined) return null;
  let at: Date | null;
  try {
    at = await scanner.signaturesAt();
  } catch {
    return null;
  }
  if (at === null) return null;
  const age = Math.max(0, Math.floor((now() - at.getTime()) / 1000));
  scannerSignatureAge.set(age, {});
  return age;
}

/** Starts the poll; the returned function stops it. The timer never keeps the process alive. */
export function startSignatureMonitor(
  scanner: Pick<Scanner, 'signaturesAt'>,
  intervalMs: number = SIGNATURE_POLL_MS,
): () => void {
  if (scanner.signaturesAt === undefined) return () => undefined;
  let busy = false;
  const tick = (): void => {
    if (busy) return;
    busy = true;
    // pollSignatureAge never rejects: it reports nothing for a scanner that cannot be asked.
    pollSignatureAge(scanner)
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
