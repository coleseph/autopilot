/**
 * One-tap approval reads and the revise rule (T-708, docs/design/T-708.md sections 4 and 11).
 *
 * An approval covers exactly what the user saw: the draft version and the answers the extension
 * will fill. Answers are filled by reference, so a change to any input behind them (the
 * application's answer rows, the user's stored answers and self-ID, the profile's overrides, the
 * resume files) after the approval means the user has not approved what would be filled.
 * `reviseIfApproved` moves such an application back to `awaiting_review` in the writer's
 * transaction; `approvalIsCurrent` is the fill-time check that catches every other writer,
 * deletions included, by comparing the input fingerprint stored at approve time.
 *
 * Call inside withUserTx (RLS) or withSystemTx with a user-subject scope.
 */
import type { Actor, TraceOrigin, TransitionReason } from '@autopilot/contracts';
import { sql } from 'drizzle-orm';
import { APPROVAL_INPUTS } from './approval-inputs.js';
import { applyTransition } from './applications.js';
import { voidPendingPress } from './send-press.js';
import type { Tx } from './tx.js';

/**
 * True when the application is in `approved`. Unlocked, and blind to inputs changed since the
 * approval: for display only. A fill or submit (T-732) must use `approvalIsCurrent` instead.
 */
export async function isApprovedForSubmit(tx: Tx, applicationId: string): Promise<boolean> {
  return (await approvedAt(tx, applicationId)) !== null;
}

/** When the application was approved, or null when it is not in `approved`. */
export async function approvedAt(tx: Tx, applicationId: string): Promise<Date | null> {
  const res = await tx.execute<{ at: string | Date | null }>(sql`
    SELECT state_changed_at AS at FROM applications
     WHERE id = ${applicationId} AND state = 'approved'`);
  const at = res.rows[0]?.at ?? null;
  return at === null ? null : new Date(at);
}

/**
 * True when the application is `approved` and nothing it fills from was inserted, changed or
 * deleted since the approval (the stored input fingerprint still matches). Locks the application
 * row (FOR SHARE) so an approval cannot change under the caller. T-732 calls this at submit time.
 */
export async function approvalIsCurrent(tx: Tx, applicationId: string): Promise<boolean> {
  const res = await tx.execute<{ current: boolean }>(sql`
    SELECT (a.state = 'approved' AND a.approval_inputs IS NOT NULL
            AND a.approval_inputs = ${APPROVAL_INPUTS}) AS current
      FROM applications a
     WHERE a.id = ${applicationId}
     FOR SHARE OF a`);
  return res.rows[0]?.current === true;
}

export interface ReviseInput {
  readonly applicationId: string;
  /** The user, or the worker writing answers. */
  readonly actor: Actor;
  readonly reason: Extract<TransitionReason, 'draft_edited' | 'answers_changed'>;
  readonly trace: TraceOrigin;
}

/**
 * Back to review when the application is approved; a no-op otherwise. Locks the row first, so a
 * concurrent approve either commits before (and is revised here) or waits for this write.
 */
export async function reviseIfApproved(tx: Tx, input: ReviseInput): Promise<boolean> {
  const res = await tx.execute<{ state: string }>(
    sql`SELECT state FROM applications WHERE id = ${input.applicationId} FOR UPDATE`,
  );
  if (res.rows[0]?.state !== 'approved') return false;
  await applyTransition(tx, {
    applicationId: input.applicationId,
    event: 'revise',
    actor: input.actor,
    reason: input.reason,
    trace: input.trace,
  });
  // T-1011: a press covered what was on the screen; what is revised was not on it.
  await voidPendingPress(tx, input.applicationId, 'revised');
  return true;
}
