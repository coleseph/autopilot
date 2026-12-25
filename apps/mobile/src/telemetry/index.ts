/**
 * The app's one telemetry instance (T-936 part 2). The pending crash goes through the T-911
 * security wrapper, the only module allowed to write a file.
 */
import { savePendingCrash, takePendingCrash } from '../security/telemetry-pending';
import { deviceFields, type DeviceFields } from './device';
import { createTelemetry, type Telemetry } from './telemetry';
import type { ErrorUtilsLike, RejectionTrackerHost } from './crash';

export { setCurrentScreen } from './screen';
export { FLUSH_EVERY_MS, type Telemetry } from './telemetry';
export { startSending, type SendingDeps } from './sender';

let device: DeviceFields | undefined;

export const appTelemetry: Telemetry = createTelemetry({
  device: () => (device ??= deviceFields()),
  now: () => Date.now(),
  // Sampling only (D6): no id, key or secret comes from this.
  random: () => Math.random(),
  pending: { save: (e) => savePendingCrash(e), take: () => takePendingCrash() },
});

/** Hermes's runtime object, which holds the promise rejection tracker. */
export function hermesInternal(): RejectionTrackerHost | undefined {
  return (globalThis as { HermesInternal?: RejectionTrackerHost }).HermesInternal;
}

/** React Native's global `ErrorUtils`, when the runtime has one (it always does on a phone). */
export function globalErrorUtils(): ErrorUtilsLike | undefined {
  return (globalThis as { ErrorUtils?: ErrorUtilsLike }).ErrorUtils;
}
