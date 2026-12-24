/**
 * T-728 email outcomes (docs/design/T-728-email-outcomes.md E3): the applications an employer
 * email may move. Read in the user's own transaction (withUserTx), so RLS limits it to that user.
 *
 * A candidate is past submit and still open to an employer's reply (`ghosted` included: an interview
 * or a rejection can still arrive), was submitted within the window, and has a company and an ATS.
 * Only ids, the state, the ATS vendor and the company's normalized name leave this function.
 */
import type { ApplicationEvent, TraceOrigin } from '@autopilot/contracts';
import { EMAIL_OUTCOME_ACTOR, InvalidTransitionError } from '@autopilot/core';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { applyTransition, EMAIL_OUTCOME_UNDO_DAYS } from './applications.js';
import { emailEvents, undoLog } from './schema/inbox.js';
import { auditEvents } from './schema/platform.js';
import type { Tx } from './tx.js';

/** undo_log.action of the row that lets the user undo an email's move (design E5). */
export const EMAIL_OUTCOME_UNDO_ACTION = 'application_transition';
/** The audit actor of an email-outcome move (the transition actor is EMAIL_OUTCOME_ACTOR). */
export const EMAIL_OUTCOME_AUDIT_ACTOR = 'system:email_outcome';

export const OUTCOME_CANDIDATE_STATES = [
  'submitted',
  'acknowledged',
  'assessment',
  'interview_requested',
  'interviewing',
  'ghosted',
] as const;

/** Days after submit in which an employer email may still move the application. */
export const OUTCOME_WINDOW_DAYS = 60;

export interface OutcomeCandidate {
  readonly applicationId: string;
  readonly state: (typeof OUTCOME_CANDIDATE_STATES)[number];
  /** The application's ATS (`applications.ats`), compared with the sender's vendor. */
  readonly ats: string;
  /** `companies.normalized_name`, or the lowercased name when that is unset. */
  readonly company: string;
}

export async function listOutcomeCandidates(tx: Tx, userId: string): Promise<OutcomeCandidate[]> {
  const states = sql.join(
    OUTCOME_CANDIDATE_STATES.map((s) => sql`${s}`),
    sql`, `,
  );
  const res = await tx.execute<{
    application_id: string;
    state: OutcomeCandidate['state'];
    ats: string;
    company: string;
  }>(sql`
    SELECT a.id AS application_id, a.state, a.ats,
           coalesce(c.normalized_name, lower(c.name)) AS company
      FROM applications a
      JOIN jobs j ON j.id = a.job_id
      JOIN companies c ON c.id = j.company_id
     WHERE a.user_id = ${userId}
       AND a.state IN (${states})
       AND coalesce(c.normalized_name, c.name) IS NOT NULL
       -- The first submit starts the window: an undo back to submitted never restarts it.
       AND (SELECT min(e.created_at) FROM application_events e
             WHERE e.application_id = a.id AND e.to_state = 'submitted')
           > now() - make_interval(days => ${OUTCOME_WINDOW_DAYS})
     ORDER BY a.id`);
  return res.rows.map((r) => ({
    applicationId: r.application_id,
    state: r.state,
    ats: r.ats,
    company: r.company,
  }));
}

export type EmailOutcomeResult = 'moved' | 'linked' | 'not_applicable';

/**
 * Records what one employer email means for its one matching application (design E4 to E6), in
 * the transaction that inserted the email event. Always links the email to the application; in
 * active mode also moves the application, writes the undo row and the audit event. A move the
 * state machine refuses (already there, or backwards) changes nothing and is not an error.
 */
export async function recordEmailOutcome(
  tx: Tx,
  o: {
    readonly userId: string;
    readonly emailEventId: string;
    readonly applicationId: string;
    readonly event: ApplicationEvent;
    readonly live: boolean;
    readonly trace: TraceOrigin;
  },
): Promise<EmailOutcomeResult> {
  await tx
    .update(emailEvents)
    .set({ linkedApplicationId: o.applicationId })
    .where(
      and(
        eq(emailEvents.id, o.emailEventId),
        eq(emailEvents.userId, o.userId),
        isNull(emailEvents.linkedApplicationId),
      ),
    );
  if (!o.live) return 'linked';
  try {
    // A savepoint, so a refused move leaves the email's own rows in place.
    await tx.transaction((sp) =>
      applyTransition(sp, {
        applicationId: o.applicationId,
        event: o.event,
        actor: EMAIL_OUTCOME_ACTOR,
        reason: 'email_signal',
        emailEventId: o.emailEventId,
        trace: o.trace,
      }),
    );
  } catch (err) {
    if (err instanceof InvalidTransitionError) return 'not_applicable';
    throw err;
  }
  await tx.insert(undoLog).values({
    userId: o.userId,
    emailEventId: o.emailEventId,
    action: EMAIL_OUTCOME_UNDO_ACTION,
    expiresAt: sql`now() + make_interval(days => ${EMAIL_OUTCOME_UNDO_DAYS})`,
  });
  await tx.insert(auditEvents).values({
    userId: o.userId,
    actor: EMAIL_OUTCOME_AUDIT_ACTOR,
    action: 'application.email_outcome',
    targetType: 'email_event',
    targetId: o.emailEventId,
    reason: 'policy',
    traceId: o.trace.traceId,
  });
  return 'moved';
}

/**
 * The user's undo of an email's move (design E7), in their own transaction. `none` when the email
 * moved nothing or its undo has expired or been used; `refused` when the application has moved
 * since, so undo never rewinds a later change.
 */
export async function undoEmailOutcome(
  tx: Tx,
  o: { readonly userId: string; readonly emailEventId: string; readonly trace: TraceOrigin },
): Promise<'undone' | 'refused' | 'none'> {
  const [row] = await tx
    .select({ undoId: undoLog.id, applicationId: emailEvents.linkedApplicationId })
    .from(undoLog)
    .innerJoin(emailEvents, eq(undoLog.emailEventId, emailEvents.id))
    .where(
      and(
        eq(undoLog.userId, o.userId),
        eq(undoLog.emailEventId, o.emailEventId),
        eq(undoLog.action, EMAIL_OUTCOME_UNDO_ACTION),
        isNull(undoLog.undoneAt),
        gt(undoLog.expiresAt, sql`now()`),
      ),
    )
    .limit(1)
    .for('update', { of: undoLog });
  if (row?.applicationId == null) return 'none';
  const applicationId = row.applicationId;
  try {
    await tx.transaction((sp) =>
      applyTransition(sp, {
        applicationId,
        event: 'undo_email_outcome',
        actor: `user:${o.userId}`,
        trace: o.trace,
      }),
    );
  } catch (err) {
    if (err instanceof InvalidTransitionError) return 'refused';
    throw err;
  }
  await tx
    .update(undoLog)
    .set({ undoneAt: sql`now()`, updatedAt: sql`now()` })
    .where(eq(undoLog.id, row.undoId));
  await tx.insert(auditEvents).values({
    userId: o.userId,
    actor: `user:${o.userId}`,
    action: 'application.email_outcome',
    targetType: 'email_event',
    targetId: o.emailEventId,
    reason: 'user_request',
    traceId: o.trace.traceId,
  });
  return 'undone';
}
