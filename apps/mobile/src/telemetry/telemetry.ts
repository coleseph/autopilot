/**
 * Wiring for the phone's crash and health events (T-936 part 2). The crash handler goes in at
 * start-up, before any screen, so a crash on the first screen is kept. Sending starts only once
 * there is a session, because the route is for signed-in phones (D1): the session mount calls
 * `startSending` with its bearer transport, and stops it on sign-out.
 */
import { run, type Transport } from '@autopilot/app-client';
import {
  callRoute,
  clientEvents,
  ERROR_CODES,
  type CallFailure,
  type ClientEvent,
} from '@autopilot/contracts';
import { installCrashHandler, type ErrorUtilsLike } from './crash';
import type { DeviceFields } from './device';
import { EventQueue, type EventDraft } from './queue';
import { currentScreen } from './screen';

/** How often queued events are sent while the app is in the foreground (D6). */
export const FLUSH_EVERY_MS = 60_000;

export interface PendingStore {
  save(event: Extract<ClientEvent, { name: 'app.crash' }>): boolean;
  take(): Extract<ClientEvent, { name: 'app.crash' }> | null;
}

export interface TelemetryDeps {
  readonly device: () => DeviceFields;
  /** Monotonic enough milliseconds; the session clock starts at `createTelemetry`. */
  readonly now: () => number;
  readonly random: () => number;
  readonly pending: PendingStore;
}

const CODES: ReadonlySet<string> = new Set(ERROR_CODES);

export interface Telemetry {
  readonly queue: EventQueue;
  /** Hooks the global error handler. Returns the undo. */
  installCrashes(errorUtils: ErrorUtilsLike): () => void;
  /** For the bearer transport's `onCallFailed`. */
  readonly callFailed: (f: CallFailure & { readonly traceId: string }) => void;
  /** The first render is done: `app.start` with the cold start time. Once per session. */
  started(): void;
  /** Sends the pending crash, then every queued event, through the session's transport. */
  flush(transport: Transport): Promise<void>;
}

export function createTelemetry(deps: TelemetryDeps): Telemetry {
  const startedAt = deps.now();
  const sessionMs = () => deps.now() - startedAt;
  const queue = new EventQueue({ device: deps.device, sessionMs, random: deps.random });
  let startSent = false;
  let pendingTaken = false;
  return {
    queue,
    installCrashes: (errorUtils) =>
      installCrashHandler({
        errorUtils,
        screen: currentScreen,
        uptimeMs: sessionMs,
        onFatal: (draft: EventDraft) => {
          const event = queue.complete(draft);
          if (event?.name === 'app.crash') deps.pending.save(event);
        },
        onNonFatal: (draft) => {
          queue.add(draft);
        },
      }),
    callFailed: (f) => {
      queue.add({
        name: 'call.failed',
        route: f.route,
        status: f.status,
        errorCode: CODES.has(f.errorCode) ? f.errorCode : 'none',
        durationMs: Math.max(0, Math.round(f.durationMs)),
        traceId: f.traceId,
      });
    },
    started: () => {
      if (startSent) return;
      startSent = true;
      queue.add({ name: 'app.start', coldStartMs: Math.min(120_000, Math.round(sessionMs())) });
    },
    flush: async (transport) => {
      if (!pendingTaken) {
        pendingTaken = true;
        const crash = deps.pending.take();
        if (crash !== null) queue.keep(crash);
      }
      // The events call itself is never reported, so a failing route cannot feed itself.
      const quiet: Transport = {
        kind: transport.kind,
        preflight: (grant) => transport.preflight(grant),
        options: (grant) => transport.options(grant),
        randomBytes: (n) => transport.randomBytes(n),
      };
      await queue.flush(async (events) => {
        const res = await run(quiet, (opts) =>
          callRoute(clientEvents, { body: { events: [...events] } }, opts),
        );
        return res.ok;
      });
    },
  };
}
