/**
 * The send route health window and its daily record (T-959 part 2, docs/design/T-959.md D7-D9).
 * Run both inside `withSystemTx` with scope `send_health` and no user (migration 0109 refuses any
 * other caller). The window returns counts, fit percentiles and one incident kind, never an id.
 * `recordRouteHealth` recounts the window in the database, so the stored numbers are never the
 * caller's. Its decision can only close a route or leave it as it is.
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  SEND_ATS,
  SEND_AUDIENCES,
  SEND_ROUTES,
  type SendAts,
  type SendRoute,
} from './send-routes.js';
import type { Tx } from './tx.js';

export const ROUTE_HEALTH_INCIDENTS = [
  'submit_without_intent',
  'duplicate_send',
  'check_mishandled',
] as const;
export type RouteHealthIncident = (typeof ROUTE_HEALTH_INCIDENTS)[number];

const Percentiles = z
  .array(z.number().min(0).max(100))
  .length(3)
  .nullable()
  .transform((p) => (p === null ? null : { p25: p[0] ?? 0, p50: p[1] ?? 0, p75: p[2] ?? 0 }));

const WindowRow = z.object({
  audience: z.enum(SEND_AUDIENCES),
  window_start: z.coerce.date(),
  window_end: z.coerce.date(),
  n_auto: z.number().int().min(0),
  confirmed_auto: z.number().int().min(0),
  n_hand: z.number().int().min(0),
  confirmed_hand: z.number().int().min(0),
  fit_auto: Percentiles,
  fit_hand: Percentiles,
  incident: z.enum(ROUTE_HEALTH_INCIDENTS).nullable(),
});

export interface RouteHealthWindow {
  readonly audience: (typeof SEND_AUDIENCES)[number];
  readonly windowStart: Date;
  readonly windowEnd: Date;
  readonly auto: {
    readonly sends: number;
    readonly confirmed: number;
    readonly fit: FitSpread | null;
  };
  readonly hand: {
    readonly sends: number;
    readonly confirmed: number;
    readonly fit: FitSpread | null;
  };
  readonly incident: RouteHealthIncident | null;
}
export interface FitSpread {
  readonly p25: number;
  readonly p50: number;
  readonly p75: number;
}

function checkRoute(ats: SendAts, route: SendRoute): void {
  if (!SEND_ATS.includes(ats) || !SEND_ROUTES.includes(route)) throw new Error('unknown route');
}

/** One window for one route, as of `asOf` (about now). Throws on anything unexpected. */
export async function readRouteWindow(
  tx: Tx,
  ats: SendAts,
  route: SendRoute,
  asOf: Date,
): Promise<RouteHealthWindow> {
  checkRoute(ats, route);
  const res = await tx.execute(
    sql`SELECT * FROM app_send_route_window(${ats}, ${route}, ${asOf.toISOString()}::timestamptz)`,
  );
  const r = WindowRow.parse(res.rows[0]);
  return {
    audience: r.audience,
    windowStart: r.window_start,
    windowEnd: r.window_end,
    auto: { sends: r.n_auto, confirmed: r.confirmed_auto, fit: r.fit_auto },
    hand: { sends: r.n_hand, confirmed: r.confirmed_hand, fit: r.fit_hand },
    incident: r.incident,
  };
}

export type RouteHealthDecision =
  | { readonly decision: 'close'; readonly reason: 'confirmations_dropped' | RouteHealthIncident }
  | { readonly decision: 'no_change' | 'insufficient_sample'; readonly reason?: undefined };

export const ROUTE_HEALTH_OUTCOMES = [
  'close',
  'no_change',
  'insufficient_sample',
  'already_closed',
  'already_recorded',
] as const;
export type RouteHealthOutcome = (typeof ROUTE_HEALTH_OUTCOMES)[number];

/**
 * Records the day for one route and, on `close`, closes it in the same transaction. Returns what
 * was recorded: `already_closed` when the route was at nobody, `already_recorded` on a second run
 * the same UTC day (nothing is written or closed twice).
 */
export async function recordRouteHealth(
  tx: Tx,
  input: {
    readonly ats: SendAts;
    readonly route: SendRoute;
    readonly asOf: Date;
    readonly decision: RouteHealthDecision;
    readonly upperBound: number | null;
    readonly traceId: string;
  },
): Promise<RouteHealthOutcome> {
  checkRoute(input.ats, input.route);
  const res = await tx.execute<{ outcome: string }>(
    sql`SELECT app_record_route_health(${input.ats}, ${input.route}, ${input.asOf.toISOString()}::timestamptz,
          ${input.decision.decision}, ${input.decision.reason ?? null}, ${input.upperBound}::double precision,
          ${input.traceId}) AS outcome`,
  );
  return z.enum(ROUTE_HEALTH_OUTCOMES).parse(res.rows[0]?.outcome);
}

/**
 * System scope `ops_metrics`: hours the longest-held open route has been held, 0 when none is
 * (`app_send_route_hold_hours`). A number only.
 */
export async function readSendRouteHoldHours(tx: Tx): Promise<number> {
  const res = await tx.execute<{ h: number }>(sql`select app_send_route_hold_hours() as h`);
  return res.rows[0]?.h ?? 0;
}
