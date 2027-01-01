/**
 * Whether the person's own browser may send an application (T-957). `extensionMayClaim` is the one
 * question asked before an extension attempt is created, in the same transaction, and before an
 * application is left waiting for the browser. Today it answers from the T-959 switch and from
 * whether a browser is paired. T-759 puts its choice of route behind this answer, so callers handle
 * the closed set of refusals and never a plain yes or no.
 */
import { sql } from 'drizzle-orm';
import { SEND_ATS, sendRouteAllows, unattendedRoute, type SendAts } from './send-routes.js';
import type { Tx } from './tx.js';

export type ExtensionRefusal =
  /** Not this person's application, or on a hiring system without a send route. */
  | 'not_available'
  /** The T-959 switch does not let this person send from the browser on this system. */
  | 'route_closed'
  /** No browser is paired, or none has a session that is still good. */
  | 'no_browser'
  /** Another route takes this application (T-759). */
  | 'other_route';

export type ExtensionClaimAnswer =
  | {
      readonly allowed: true;
      readonly ats: Exclude<SendAts, 'autopilot'>;
      readonly passiveChecks: boolean;
    }
  | { readonly allowed: false; readonly reason: ExtensionRefusal };

const isSendAts = (v: string | null): v is SendAts =>
  v !== null && (SEND_ATS as readonly string[]).includes(v);

/** A throw is the caller's to read as closed, like `sendRouteAllows`. */
export async function extensionMayClaim(
  tx: Tx,
  req: { readonly userId: string; readonly applicationId: string },
): Promise<ExtensionClaimAnswer> {
  const rows = await tx.execute<{ ats: string | null }>(
    sql`SELECT ats FROM applications WHERE id = ${req.applicationId} AND user_id = ${req.userId}`,
  );
  const ats = rows.rows[0]?.ats ?? null;
  // A job written in the app is delivered in the app, never from a browser (T-969 D3).
  if (!isSendAts(ats) || ats === 'autopilot') return { allowed: false, reason: 'not_available' };
  const route = await sendRouteAllows(tx, ats, 'extension');
  if (!route.allowed) return { allowed: false, reason: 'route_closed' };
  if ((await extensionSeenAt(tx, req.userId)) === null)
    return { allowed: false, reason: 'no_browser' };
  return { allowed: true, ats, passiveChecks: route.passiveChecks };
}

/**
 * True when some route may send automatically for this person on this hiring system: the runner's
 * (`in_app` for a job written in the app), or their own browser's when one is paired. T-759 decides which route goes first.
 */
export async function anySendRouteOpen(tx: Tx, userId: string, ats: string): Promise<boolean> {
  if (!isSendAts(ats)) return false;
  if ((await sendRouteAllows(tx, ats, unattendedRoute(ats))).allowed) return true;
  if (ats === 'autopilot') return false;
  if (!(await sendRouteAllows(tx, ats, 'extension')).allowed) return false;
  return (await extensionSeenAt(tx, userId)) !== null;
}

/**
 * When a paired browser of this person was last heard from, or null when none is paired. A browser
 * in use gets a new refresh token at least every quarter of an hour, so the newest live row is at most
 * that much older than its last call.
 */
export async function extensionSeenAt(tx: Tx, userId: string): Promise<Date | null> {
  const rows = await tx.execute<{ at: Date | string | null }>(sql`
    SELECT max(created_at) AS at FROM extension_pairings
     WHERE user_id = ${userId} AND audience = 'extension'
       AND revoked_at IS NULL AND used_at IS NULL AND expires_at > now()`);
  const at = rows.rows[0]?.at ?? null;
  return at === null ? null : new Date(at);
}

export interface SilentAttempt {
  readonly userId: string;
  readonly attemptId: string;
}

/** System scope `extension_sends`: extension attempts nobody reported on. Ids only, oldest first. */
export async function listSilentExtensionAttempts(
  tx: Tx,
  req: { readonly ageMinutes: number; readonly limit: number },
): Promise<SilentAttempt[]> {
  const res = await tx.execute<{ user_id: string; attempt_id: string }>(
    sql`SELECT user_id, attempt_id FROM app_silent_extension_attempts(${Math.trunc(req.ageMinutes)}, ${Math.trunc(req.limit)})`,
  );
  return res.rows.map((r) => ({ userId: r.user_id, attemptId: r.attempt_id }));
}
