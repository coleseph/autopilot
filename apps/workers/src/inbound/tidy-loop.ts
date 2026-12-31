/**
 * Every hour, from the start of the service on (T-1014 part 4). Each task does it; two at the same time
 * do no harm. A pass that fails is tried again an hour later, and an alarm tells when none has
 * worked for three hours (infra: job-mail-service.ts).
 */
import type { Logger } from '@autopilot/observability';
import { pause } from './consume.js';

const EVERY_MS = 3_600_000;

export async function tidyHourly(
  tidy: (signal: AbortSignal) => Promise<unknown>,
  log: Logger,
  signal: AbortSignal,
  everyMs = EVERY_MS,
): Promise<void> {
  while (!signal.aborted) {
    try {
      await tidy(signal);
    } catch (e) {
      log.error('job mail clean-up failed', {
        outcome: 'failed',
        errorCode: e instanceof Error ? e.name : 'unknown',
      });
    }
    await pause(everyMs, signal);
  }
}
