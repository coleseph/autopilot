/**
 * Queue cap decision (T-311, docs/design/T-202.md section 5, AB-01). Pure: the caller counts
 * reservations under a per-user advisory lock and decrements in the same transaction.
 *
 * A reservation is an application in a counted state (the company-cooldown states: everything from
 * `queued` on, `withdrawn` and `failed_final` only once submitted), anchored at `submitted_at`, else
 * `created_at`. Counting in-flight rows, not only submitted ones, is what stops concurrent
 * requests from all passing before any of them submits (AC 1).
 */
import { capAllowance, DEFAULT_LIMITS, type Limits, type UsageWindow } from '../profiles/limits.js';

/** At most this many applications per user per board in a rolling day (T-409 design section 8). */
export const BOARD_DAILY_LIMIT = 2;

export interface CapUsage {
  readonly user: UsageWindow;
  readonly profile: UsageWindow;
  /** Reservations on the job's board in the rolling day; 0 when the job has no board. */
  readonly boardDay: number;
}

export type CapDenial = 'daily_cap' | 'weekly_cap' | 'board_daily_limit';

export type CapDecision =
  | { readonly ok: true; readonly remaining: { readonly day: number; readonly week: number } }
  | { readonly ok: false; readonly reason: CapDenial };

/**
 * May one more application be reserved now? Hard ceilings apply per user whatever the plan or the
 * number of profiles; plan limits may only lower them (capAllowance clamps).
 */
export function capDecision(
  profileCaps: { readonly dailyCap: number; readonly weeklyCap: number },
  usage: CapUsage,
  limits: Limits = DEFAULT_LIMITS,
): CapDecision {
  const left = capAllowance(profileCaps, usage.profile, usage.user, limits);
  if (left.day <= 0) return { ok: false, reason: 'daily_cap' };
  if (left.week <= 0) return { ok: false, reason: 'weekly_cap' };
  if (usage.boardDay >= BOARD_DAILY_LIMIT) return { ok: false, reason: 'board_daily_limit' };
  return { ok: true, remaining: { day: left.day - 1, week: left.week - 1 } };
}
