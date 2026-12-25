/**
 * When queued health events are sent (T-936 D6): every FLUSH_EVERY_MS, on background, and once as
 * soon as sending starts (so the pending crash from the last launch goes first). The root's data
 * layer starts this only for a signed-in, unlocked session and stops it the moment either ends;
 * `canSend` is asked again before every flush, so nothing goes out between the two. One flush at
 * a time: a tick while one is in flight is skipped, not queued.
 */
import type { Transport } from '@autopilot/app-client';
import { FLUSH_EVERY_MS } from './telemetry';

export interface SendingDeps {
  readonly flush: (transport: Transport) => Promise<void>;
  readonly transport: Transport;
  /** Signed in and not locked, right now. */
  readonly canSend: () => boolean;
  /** Calls `fn` every `ms`; returns the stop. */
  readonly every: (ms: number, fn: () => void) => () => void;
  /** Calls `fn` when the app goes to the background; returns the stop. */
  readonly onBackground: (fn: () => void) => () => void;
}

export function startSending(deps: SendingDeps): () => void {
  let stopped = false;
  let busy = false;
  const tick = (): void => {
    if (stopped || busy || !deps.canSend()) return;
    busy = true;
    deps
      .flush(deps.transport)
      .catch(() => undefined)
      .finally(() => {
        busy = false;
      });
  };
  const stopTimer = deps.every(FLUSH_EVERY_MS, tick);
  const stopBackground = deps.onBackground(tick);
  tick();
  return () => {
    stopped = true;
    stopTimer();
    stopBackground();
  };
}
