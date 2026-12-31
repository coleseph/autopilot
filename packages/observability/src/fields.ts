import type { ClientAssertionRejectReason, SecurityEventCode } from '@autopilot/contracts';
import type { COLUMNS } from './classification.generated.js';

/** Keys a caller may log directly. Values must be ids, enums, numbers or booleans (see redact.ts). */
export const SAFE_KEYS = [
  'userId',
  'applicationId',
  'jobId',
  'profileId',
  'workflowId',
  'route',
  'method',
  'status',
  'statusCode',
  'durationMs',
  'count',
  'attempt',
  'errorCode',
  'event',
  'fromState',
  'toState',
  'lane',
  'model',
  'promptVersion',
  'outcome',
  'queue',
  'component',
  'costUsd',
  'queueDepth',
  'ageSeconds',
  // T-714: crawl.host.budget_used. hostClass is an enum (ats_api | company); ratio a number 0..1.
  'hostClass',
  'ratio',
  // T-703: the worker role (general | privacy) on scheduler.check, for per-role alarms.
  'role',
  // T-705: match.fanout counts (numbers only).
  'enqueued',
  'skippedInactive',
  'skippedBudget',
  // T-702: the worker slot number (a small integer) on worker.slot.* lines.
  'slot',
  // T-713 section 6: enrich.backlog (level: pending | basic) and llm.route.spend_forecast.
  'level',
  'forecastMicros',
  // CO-17: auto.launch_refused. vendor is an AutoVendor or 'none'; hostHash is 16 hex characters
  // of SHA-256 over the normalized host (never the host itself).
  // T-822: on crawl.board.shape_failed and crawl.postings.*, vendor is the hiring system's key.
  'vendor',
  'hostHash',
  // CO-24: email.reuse, a pair of kinds and a count bucket.
  'pair',
  'bucket',
  // CO-20: audit.export.* events carry the stream (audit | staff).
  'stream',
  // T-817: web request errors. digest is the number Next shows the person; traceId is 32 hex characters;
  // errorClass is a class name; routeType is render | action | route | proxy.
  'digest',
  'traceId',
  'errorClass',
  'routeType',
  // T-936: a phone's client.event line. All numbers, enums or fixed-format ids (contract
  // ClientEvent): clientEvent is the event name, sessionMs the time since the app started, and
  // callTraceId the trace id the phone sent with a failed call (traceId stays the line's own trace).
  'clientEvent',
  'callTraceId',
  'sessionMs',
  'platform',
  'osMajor',
  'appVersion',
  'buildId',
  'coldStartMs',
  'crashKind',
  'screen',
  'uptimeMs',
  'restarted',
  'renderMs',
  'sample',
  // T-980 D6: llm.budget_near_limit. budgetScope is route | pot, budgetName a route name or a pot
  // (people | background), percent a whole number: no user id, ever.
  'budgetScope',
  'budgetName',
  'percent',
] as const;
export type SafeKey = (typeof SAFE_KEYS)[number];

export type ColumnKey = keyof typeof COLUMNS;

/** A register column value. Typed against the generated register, so a typo fails typecheck. */
export interface ColValue {
  readonly column: ColumnKey;
  readonly value: unknown;
}

export function col(column: ColumnKey, value: unknown): ColValue {
  return { column, value };
}

export type LogFields = Partial<Record<SafeKey, string | number | boolean>> & {
  /** Why a request was denied. Kept only when it is a SECURITY_EVENT_CODES token (see redact.ts). */
  code?: SecurityEventCode;
  /** The cause of a denial. Kept only when it is a client-assertion reject reason. */
  reason?: ClientAssertionRejectReason;
  cols?: readonly ColValue[];
  /** A phone crash's stack positions (T-936 D4). Kept only as at most 50 [bundle, line, column] integer triples. */
  frames?: readonly (readonly [number, number, number])[];
};
