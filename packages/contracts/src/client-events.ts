/**
 * Crash and health events from the phone (T-936, MD-09). The rule (design section 1): only
 * numbers, enum values and fixed-format ids leave the phone, never a string that a user, an
 * employer or an error message could have written. Every object is strict and every string is an
 * enum or a bounded regex; client-events.test.ts walks the schema to keep it that way.
 */
import { z } from 'zod';
import { ERROR_CODES } from './errors';
import { MOBILE_SCREENS } from './mobile-screens';
import { TraceIdSchema } from './trace';

/** A batch is at most this many events (D6). */
export const CLIENT_EVENTS_MAX_BATCH = 20;
/** And at most this many bytes; a larger body is 413 before it is parsed (D6). */
export const CLIENT_EVENTS_MAX_BYTES = 16 * 1024;
/** A crash sends at most this many stack frames (D4). */
export const CLIENT_CRASH_MAX_FRAMES = 50;

export const CLIENT_EVENT_NAMES = ['app.start', 'app.crash', 'screen.slow', 'call.failed'] as const;
export const CLIENT_PLATFORMS = ['ios', 'android'] as const;
/**
 * The app releases the dashboards break out by version; any other version is recorded as `other`,
 * so the dimension stays bounded. The release workflow (T-939) adds each store release, and T-914's
 * minimum version removes the old ones.
 */
export const MOBILE_APP_RELEASES = ['1.0.0'] as const;
export const CLIENT_CRASH_KINDS = ['js_fatal', 'js_nonfatal', 'unhandled_rejection'] as const;
/** The error class of a crash, as an enum: never the message (D4). */
export const CLIENT_ERROR_CLASSES = [
  'TypeError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'Error',
  'ApiError',
  'other',
] as const;

const int = (min: number, max: number) => z.number().int().min(min).max(max);
/** The T-939 build id: the commit's 12-character short sha. */
export const BuildId = z.string().regex(/^[0-9a-f]{12}$/);
/** Plain semver, no pre-release or build suffix. */
export const AppVersion = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,3})\.(?:0|[1-9]\d{0,3})\.(?:0|[1-9]\d{0,3})$/);
/**
 * A contract id's shape. The route table imports this module, so the API checks that the id is in
 * the table (client-events/record.ts) before it records the batch.
 */
export const ClientRouteId = z.string().regex(/^[a-z][A-Za-z]{1,30}\.[a-z][A-Za-z_]{1,40}$/);

const base = {
  /** Milliseconds since this app session started: a counter, not a wall clock. */
  at: int(0, 7 * 24 * 3600 * 1000),
  platform: z.enum(CLIENT_PLATFORMS),
  osMajor: int(10, 40),
  appVersion: AppVersion,
  buildId: BuildId,
};
const Screen = z.enum(MOBILE_SCREENS);
const Sample = z.union([z.literal(1), z.literal(10)]);

/** One stack frame as a position: bundle index, line and column (D4). No names, no paths. */
export const ClientFrame = z.strictObject({
  b: int(0, 9),
  l: int(1, 10_000_000),
  c: int(0, 1_000_000),
});

export const AppStartEvent = z.strictObject({
  name: z.literal('app.start'),
  ...base,
  coldStartMs: int(0, 120_000),
  sample: Sample,
});
export const AppCrashEvent = z.strictObject({
  name: z.literal('app.crash'),
  ...base,
  kind: z.enum(CLIENT_CRASH_KINDS),
  errorClass: z.enum(CLIENT_ERROR_CLASSES),
  screen: Screen,
  uptimeMs: int(0, 7 * 24 * 3600 * 1000),
  frames: z.array(ClientFrame).max(CLIENT_CRASH_MAX_FRAMES),
  /** True when the event comes from the pending file written by the dying process (D5). */
  restarted: z.boolean(),
});
export const ScreenSlowEvent = z.strictObject({
  name: z.literal('screen.slow'),
  ...base,
  screen: Screen,
  renderMs: int(500, 120_000),
  sample: Sample,
});
export const CallFailedEvent = z.strictObject({
  name: z.literal('call.failed'),
  ...base,
  route: ClientRouteId,
  /** 0 for a network error (timeout, offline), otherwise the HTTP status. */
  status: z.union([z.literal(0), int(400, 599)]),
  errorCode: z.enum([...ERROR_CODES, 'none']),
  durationMs: int(0, 600_000),
  /** The W3C trace id the phone minted for the call (D9). */
  traceId: TraceIdSchema,
});

export const ClientEvent = z.discriminatedUnion('name', [
  AppStartEvent,
  AppCrashEvent,
  ScreenSlowEvent,
  CallFailedEvent,
]);
export type ClientEvent = z.infer<typeof ClientEvent>;

export const ClientEventsBody = z.strictObject({
  events: z.array(ClientEvent).min(1).max(CLIENT_EVENTS_MAX_BATCH),
});
export type ClientEventsBody = z.infer<typeof ClientEventsBody>;
