/**
 * The health rule for one hiring system and send route (T-959 D7 and D8, docs/design/T-959.md).
 * Pure and deterministic. The daily `send.route_health` job reads a window through the database
 * and asks this rule what to do. The rule can only close a route or leave it as it is: no input
 * widens anything (D8).
 *
 * - An incident (a submit without intent, a duplicate send, a check handled after it turned
 *   interactive) closes the route at once, whatever the sample.
 * - Below 100 automatic and 100 hand sends there is no conclusion and nothing changes.
 * - Otherwise close only when the one-sided 99% upper bound of p_auto − p_hand is below −0.05:
 *   d + 2.326·se < −0.05.
 *
 * Input that does not parse decides nothing (`invalid_window`). It does not close, because a closed
 * route reopens only after a new pilot record, and a reader bug must not wipe that record. The job
 * logs it at error level, and the job-health alarm then fires on it.
 */
import { z } from 'zod';

/** At least this many sends in each arm before the window can conclude anything (D7). */
export const ROUTE_HEALTH_MIN_SAMPLE = 100;
/** Close only when the automatic arm is confidently at least this much worse (D7). */
export const ROUTE_HEALTH_MARGIN = 0.05;
/** The one-sided 99% normal quantile (D7). */
export const ROUTE_HEALTH_Z = 2.326;

export const ROUTE_INCIDENTS = [
  'submit_without_intent',
  'duplicate_send',
  'check_mishandled',
] as const;
export type RouteIncident = (typeof ROUTE_INCIDENTS)[number];

const Count = z.number().int().min(0).max(10_000_000);

/** The fit-score spread of one arm, shown beside each verdict (the job-mix note, section 6). */
export const FitSpread = z
  .object({
    p25: z.number().min(0).max(100),
    p50: z.number().min(0).max(100),
    p75: z.number().min(0).max(100),
  })
  .strict()
  .nullable();
export type FitSpread = z.infer<typeof FitSpread>;

const Arm = z
  .object({ sends: Count, confirmed: Count, fit: FitSpread })
  .strict()
  .refine((a) => a.confirmed <= a.sends);

export const RouteWindow = z
  .object({
    auto: Arm,
    hand: Arm,
    /** The first incident since the route's last close, if any. */
    incident: z.enum(ROUTE_INCIDENTS).nullable(),
  })
  .strict();
export type RouteWindow = z.infer<typeof RouteWindow>;

export type RouteHealth =
  | {
      readonly decision: 'close';
      readonly reason: 'confirmations_dropped' | RouteIncident;
      readonly upperBound: number | null;
    }
  | { readonly decision: 'no_change'; readonly upperBound: number }
  | { readonly decision: 'insufficient_sample'; readonly upperBound: null }
  | { readonly decision: 'invalid_window'; readonly upperBound: null };

/** The one-sided 99% upper bound of p_auto − p_hand, or null when either arm is empty. */
export function upperBoundOfDrop(
  auto: { sends: number; confirmed: number },
  hand: { sends: number; confirmed: number },
): number | null {
  if (auto.sends === 0 || hand.sends === 0) return null;
  const pa = auto.confirmed / auto.sends;
  const ph = hand.confirmed / hand.sends;
  const se = Math.sqrt((pa * (1 - pa)) / auto.sends + (ph * (1 - ph)) / hand.sends);
  return pa - ph + ROUTE_HEALTH_Z * se;
}

/** True when the upper bound shows the automatic arm confidently more than the margin worse. */
export function isConfidentDrop(upperBound: number): boolean {
  return upperBound < -ROUTE_HEALTH_MARGIN;
}

export function decideRouteHealth(input: unknown): RouteHealth {
  const parsed = RouteWindow.safeParse(input);
  if (!parsed.success) return { decision: 'invalid_window', upperBound: null };
  const w = parsed.data;
  const upper = upperBoundOfDrop(w.auto, w.hand);
  if (w.incident !== null) return { decision: 'close', reason: w.incident, upperBound: upper };
  if (w.auto.sends < ROUTE_HEALTH_MIN_SAMPLE || w.hand.sends < ROUTE_HEALTH_MIN_SAMPLE)
    return { decision: 'insufficient_sample', upperBound: null };
  // Both arms have at least 100 sends here, so the bound exists.
  const bound = upper ?? 0;
  if (isConfidentDrop(bound))
    return { decision: 'close', reason: 'confirmations_dropped', upperBound: bound };
  return { decision: 'no_change', upperBound: bound };
}
