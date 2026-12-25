/**
 * JavaScript crashes as positions, never names (T-936 D4): up to 50 frames of bundle, line and
 * column, the error class as an enum, and the screen. No message, function name or path leaves the
 * phone. A fatal crash goes to the pending file before the process dies (D5).
 */
import {
  CLIENT_CRASH_MAX_FRAMES,
  CLIENT_ERROR_CLASSES,
  type ClientEvent,
  type MobileScreen,
} from '@autopilot/contracts';
import type { EventDraft } from './queue';

type Frame = { b: number; l: number; c: number };
type CrashKind = Extract<ClientEvent, { name: 'app.crash' }>['kind'];
type ErrorClass = (typeof CLIENT_ERROR_CLASSES)[number];

/** `...:line:column` at the end of a stack line, with or without the closing bracket. */
const POSITION = /:(\d{1,8}):(\d{1,7})\)?\s*$/u;
/** A frame in the app's own bundle (Hermes names it index.android.bundle, main.jsbundle or a dev URL). */
const OWN_BUNDLE = /\.(?:js)?bundle\b/u;

/** The stack's positions, top first: bundle 0 is the app's bundle, 1 anything else (Hermes internals). */
export function framesOf(stack: unknown): Frame[] {
  if (typeof stack !== 'string') return [];
  const frames: Frame[] = [];
  for (const line of stack.split('\n')) {
    if (frames.length >= CLIENT_CRASH_MAX_FRAMES) break;
    const m = POSITION.exec(line);
    if (m === null) continue;
    const l = Number(m[1]);
    const c = Number(m[2]);
    if (l < 1 || l > 10_000_000 || c > 1_000_000) continue;
    frames.push({ b: OWN_BUNDLE.test(line) ? 0 : 1, l, c });
  }
  return frames;
}

const NAMED: ReadonlySet<string> = new Set(CLIENT_ERROR_CLASSES);

/** The error's class by its name, from the closed list; anything else is `other`. */
export function errorClassOf(err: unknown): ErrorClass {
  if (!(err instanceof Error)) return 'other';
  return NAMED.has(err.name) ? (err.name as ErrorClass) : 'Error';
}

export function crashDraft(
  err: unknown,
  kind: CrashKind,
  screen: MobileScreen,
  uptimeMs: number,
): EventDraft {
  return {
    name: 'app.crash',
    kind,
    errorClass: errorClassOf(err),
    screen,
    uptimeMs: Math.max(0, Math.round(uptimeMs)),
    frames: framesOf(err instanceof Error ? err.stack : undefined),
    restarted: false,
  };
}

/** React Native's global error hook (`ErrorUtils`), as far as this module uses it. */
export interface ErrorUtilsLike {
  getGlobalHandler(): (error: unknown, isFatal?: boolean) => void;
  setGlobalHandler(handler: (error: unknown, isFatal?: boolean) => void): void;
}

export interface CrashDeps {
  readonly errorUtils: ErrorUtilsLike;
  readonly screen: () => MobileScreen;
  readonly uptimeMs: () => number;
  /** The process is about to die: keep the event for the next launch (synchronous). */
  readonly onFatal: (draft: EventDraft) => void;
  /** The app keeps running: queue it. */
  readonly onNonFatal: (draft: EventDraft) => void;
}

/**
 * Wraps the global handler: records the crash, then hands the error to the handler that was there
 * (React Native's red box in dev, the native crash in release). A fault in recording never hides
 * the crash itself. Returns a function that puts the old handler back.
 */
export function installCrashHandler(deps: CrashDeps): () => void {
  const previous = deps.errorUtils.getGlobalHandler();
  deps.errorUtils.setGlobalHandler((error, isFatal) => {
    try {
      const draft = crashDraft(
        error,
        isFatal === true ? 'js_fatal' : 'js_nonfatal',
        deps.screen(),
        deps.uptimeMs(),
      );
      if (isFatal === true) deps.onFatal(draft);
      else deps.onNonFatal(draft);
    } catch {
      // Recording failed; the crash still goes on to the previous handler.
    }
    previous(error, isFatal);
  });
  return () => {
    deps.errorUtils.setGlobalHandler(previous);
  };
}
