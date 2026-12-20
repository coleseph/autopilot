/**
 * One-tap approval reads and the revise rule (T-708, docs/design/T-708.md sections 4 and 11).
 *
 * An approval covers exactly what the user saw: the draft version and the answers the extension
 * will fill. Answers are filled by reference, so a change to any input behind them (the
 * application's answer rows, the user's stored answers and self-ID, the profile's overrides, the
 * resume files) after the approval means the user has not approved what would be filled.
 * `reviseIfApproved` moves such an application back to `awaiting_review` in the writer's
 * transaction; `approvalIsCurrent` is the fill-time check that catches every other writer.
 *
 * Call inside withUserTx (RLS) or withSystemTx with a user-subject scope.
 */
import type { Actor, TransitionReason } from '@autopilot/contracts';
import { sql } from 'drizzle-orm';
import { applyTransition, type TraceRef } from './applications.js';
import type { Tx } from './tx.js';

/** True only when the application is in `approved` (T-732 reads approval only through this). */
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
 * True when the application is `approved` and nothing it fills from changed after the approval.
 * Locks the application row (FOR SHARE) so an approval cannot change under the caller.
 */
export async function approvalIsCurrent(tx: Tx, applicationId: string): Promise<boolean> {
  const res = await tx.execute<{ current: boolean }>(sql`
    SELECT (a.state = 'approved' AND a.state_changed_at IS NOT NULL AND NOT (
             EXISTS (SELECT 1 FROM application_answers x
                      WHERE x.application_id = a.id AND x.updated_at > a.state_changed_at)
          OR EXISTS (SELECT 1 FROM application_drafts d
                      WHERE d.application_id = a.id AND d.updated_at > a.state_changed_at)
          OR EXISTS (SELECT 1 FROM answers s
                      WHERE s.user_id = a.user_id AND s.updated_at > a.state_changed_at)
          OR EXISTS (SELECT 1 FROM profile_answer_overrides o
                      WHERE o.user_id = a.user_id AND o.profile_id = a.profile_id
                        AND o.updated_at > a.state_changed_at)
          OR EXISTS (SELECT 1 FROM files f
                      WHERE f.user_id = a.user_id AND f.purpose = 'resume'
                        AND f.updated_at > a.state_changed_at))) AS current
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
  readonly trace: TraceRef;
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
  return true;
}
