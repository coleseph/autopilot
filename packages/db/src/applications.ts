/**
 * The database half of an application state change (T-107). `applyTransition`
 * is the only code that writes `applications.state`: it locks the row, asks
 * `@autopilot/core` whether the edge is legal, and in the caller's transaction
 * updates the row, appends the application_events row and enqueues the
 * outbox side effects. Migration 0005's triggers reject any other write.
 */
import {
  type TraceOrigin,
  ActorSchema,
  ApplicationEventSchema,
  LaneSchema,
  TransitionReasonSchema,
  type Actor,
  type ApplicationEvent,
  type ApplicationState,
  type TransitionReason,
} from '@autopilot/contracts';
import {
  DRAFT_START,
  EMAIL_OUTCOME_ACTOR,
  isSystemActor,
  transition,
  type TransitionResult,
} from '@autopilot/core';
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { APPROVAL_INPUTS } from './approval-inputs.js';
import { cancelOpenUsageCredit, recordUsage, voidUsage } from './billing.js';
import { enqueueOutbox } from './outbox.js';
import { applicationEvents, applications } from './schema/applying.js';
import { auditEvents } from './schema/platform.js';
import { hasSnapshot, SnapshotRequiredError } from './snapshots.js';
import { closeSharedCopy as closeCopy } from './in-app-delivery.js';
import { reviewReadyObserver, type ReviewReadyLane } from './review-ready.js';
import { afterCommit, type Tx } from './tx.js';

export interface ApplyTransitionInput {
  readonly applicationId: string;
  readonly event: ApplicationEvent;
  readonly actor: Actor;
  readonly reason?: TransitionReason;
  /** Where this transition came from (T-805): its trace id is stored on the event and its carrier rides to the effects. */
  readonly trace: TraceOrigin;
  /**
   * T-708: the request's client key (a random UUID). When an event with this key already exists
   * for the application, nothing is written and that event is returned (`replayed`); a key stored
   * on a different event answers ClientKeyReusedError.
   */
  readonly clientKey?: string;
  /** T-728: the employer email behind an email-outcome move (core requires it for that actor). */
  readonly emailEventId?: string;
  /** T-955 D2: the send approval that covered this `start_submit`; stored on the event so a send traces to its approval. */
  readonly approvalId?: string;
}

export interface AppliedTransition extends TransitionResult {
  readonly applicationId: string;
  readonly eventId: string;
  /** True when this is a repeat of an earlier request with the same client key: nothing written. */
  readonly replayed: boolean;
}

/** A client key that is already stored on another kind of event for this application (T-708). */
export class ClientKeyReusedError extends Error {
  constructor(readonly applicationId: string) {
    super('client key already used for another action on this application');
    this.name = 'ClientKeyReusedError';
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function replayOf(
  tx: Tx,
  applicationId: string,
  clientKey: string,
  event: ApplicationEvent,
): Promise<AppliedTransition | null> {
  const [prior] = await tx
    .select({
      id: applicationEvents.id,
      event: applicationEvents.event,
      fromState: applicationEvents.fromState,
      toState: applicationEvents.toState,
      actor: applicationEvents.actor,
      reason: applicationEvents.reason,
    })
    .from(applicationEvents)
    .where(
      and(
        eq(applicationEvents.applicationId, applicationId),
        eq(applicationEvents.clientKey, clientKey),
      ),
    );
  if (prior === undefined) return null;
  if (prior.event !== event) throw new ClientKeyReusedError(applicationId);
  return {
    applicationId,
    eventId: prior.id,
    from: prior.fromState as ApplicationState,
    to: prior.toState as ApplicationState,
    event,
    actor: ActorSchema.parse(prior.actor),
    reason: (prior.reason ?? null) as TransitionReason | null,
    effects: [],
    replayed: true,
  };
}

export class ApplicationNotFoundError extends Error {
  constructor(readonly applicationId: string) {
    super(`application ${applicationId} not found`);
    this.name = 'ApplicationNotFoundError';
  }
}

async function resumeStateOf(tx: Tx, applicationId: string): Promise<ApplicationState | undefined> {
  const [last] = await tx
    .select({ fromState: applicationEvents.fromState })
    .from(applicationEvents)
    .where(
      and(
        eq(applicationEvents.applicationId, applicationId),
        eq(applicationEvents.toState, 'needs_you'),
      ),
    )
    .orderBy(desc(applicationEvents.createdAt), desc(applicationEvents.id))
    .limit(1);
  const from = (last?.fromState ?? undefined) as ApplicationState | undefined;
  // submit_interrupted (T-409) leaves `submitting`: the user finishes it as One-tap, never Auto.
  return from === 'submitting' ? 'awaiting_review' : from;
}

/** How long the user may undo a move an employer email made (the Gmail undo window, T-504). */
export const EMAIL_OUTCOME_UNDO_DAYS = 30;

/**
 * The state an email's move can be undone to (T-728 email outcomes E7): only while the latest
 * event of the application is that move (actor `worker:email_outcome`), at most
 * EMAIL_OUTCOME_UNDO_DAYS old. Any later event, the user's own included, closes the window.
 */
async function revertStateOf(tx: Tx, applicationId: string): Promise<ApplicationState | undefined> {
  const [last] = await tx
    .select({
      actor: applicationEvents.actor,
      fromState: applicationEvents.fromState,
      fresh: sql<boolean>`${applicationEvents.createdAt} > now() - make_interval(days => ${EMAIL_OUTCOME_UNDO_DAYS})`,
    })
    .from(applicationEvents)
    .where(eq(applicationEvents.applicationId, applicationId))
    .orderBy(desc(applicationEvents.createdAt), desc(applicationEvents.id))
    .limit(1);
  if (last?.actor !== EMAIL_OUTCOME_ACTOR || !last.fresh) return undefined;
  return (last.fromState ?? undefined) as ApplicationState | undefined;
}

/**
 * The state an observed submit can be undone to (T-408): only when the latest event of the
 * application is `mark_submitted_manually` with reason `extension_observed`, by the same user
 * who now asks. Any later event (an email signal, an acknowledgement) closes the window.
 */
async function undoStateOf(
  tx: Tx,
  applicationId: string,
  actor: Actor,
): Promise<ApplicationState | undefined> {
  const [last] = await tx
    .select({
      event: applicationEvents.event,
      reason: applicationEvents.reason,
      actor: applicationEvents.actor,
      fromState: applicationEvents.fromState,
    })
    .from(applicationEvents)
    .where(eq(applicationEvents.applicationId, applicationId))
    .orderBy(desc(applicationEvents.createdAt), desc(applicationEvents.id))
    .limit(1);
  if (
    last?.event !== 'mark_submitted_manually' ||
    last.reason !== 'extension_observed' ||
    last.actor !== actor
  ) {
    return undefined;
  }
  return (last.fromState ?? undefined) as ApplicationState | undefined;
}

/**
 * T-956 build condition 3: the reason of the system skip a person may take back. Only when the latest
 * event of the application is that skip, made by the system or a worker (never by the person, an
 * agent or an email); core's transition() then allows only the undoable reasons. Any later event
 * closes the window.
 */
async function systemSkipReasonOf(
  tx: Tx,
  applicationId: string,
): Promise<TransitionReason | undefined> {
  const [last] = await tx
    .select({
      event: applicationEvents.event,
      reason: applicationEvents.reason,
      actor: applicationEvents.actor,
      toState: applicationEvents.toState,
    })
    .from(applicationEvents)
    .where(eq(applicationEvents.applicationId, applicationId))
    .orderBy(desc(applicationEvents.createdAt), desc(applicationEvents.id))
    .limit(1);
  if (last?.event !== 'skip' || last.toState !== 'skipped' || last.reason === null)
    return undefined;
  const actor = ActorSchema.safeParse(last.actor);
  if (!actor.success || !isSystemActor(actor.data)) return undefined;
  const reason = TransitionReasonSchema.safeParse(last.reason);
  return reason.success ? reason.data : undefined;
}

/**
 * The outbox row that sends an automatic application. A job an employer wrote in the app is delivered
 * by the privacy worker, and no browser is started for it (T-969); every other one goes to the runner.
 */
async function enqueueSend(
  tx: Tx,
  row: { readonly id: string; readonly userId: string; readonly ats: string | null },
  at: { readonly eventId: string; readonly trace: TraceOrigin; readonly availableAt?: Date },
): Promise<void> {
  const { eventId, ...when } = at;
  const ids = { applicationId: row.id, userId: row.userId };
  if (row.ats === 'autopilot')
    await enqueueOutbox(tx, {
      ...when,
      userId: row.userId,
      topic: 'workflow.deliver_in_app',
      payload: ids,
      idempotencyKey: `${eventId}:workflow.deliver_in_app`,
    });
  else
    await enqueueOutbox(tx, {
      ...when,
      userId: row.userId,
      topic: 'workflow.submit',
      payload: { ...ids, lane: 'auto' },
      idempotencyKey: `${eventId}:workflow.submit`,
    });
}

/**
 * Validate and apply one transition inside `tx` (withUserTx, or withSystemTx
 * with a user-subject scope). Throws InvalidTransitionError for an illegal edge
 * and ApplicationNotFoundError when the row is missing or not visible.
 */
export async function applyTransition(
  tx: Tx,
  input: ApplyTransitionInput,
): Promise<AppliedTransition> {
  const event = ApplicationEventSchema.parse(input.event);
  const actor = ActorSchema.parse(input.actor);
  const [row] = await tx
    .select({
      id: applications.id,
      userId: applications.userId,
      state: applications.state,
      lane: applications.lane,
      ats: applications.ats,
    })
    .from(applications)
    .where(eq(applications.id, input.applicationId))
    .for('update');
  if (row === undefined) throw new ApplicationNotFoundError(input.applicationId);
  if (input.clientKey !== undefined) {
    if (!UUID_RE.test(input.clientKey)) throw new Error('client key must be a uuid');
    // After the row lock, so two concurrent requests with one key are serialised here.
    const replay = await replayOf(tx, row.id, input.clientKey, event);
    if (replay !== null) {
      // The key binds the actor too: another user's request can never be answered from it.
      if (replay.actor !== actor) throw new ClientKeyReusedError(row.id);
      return replay;
    }
  }

  const resumeTo = event === 'resolve_needs_you' ? await resumeStateOf(tx, row.id) : undefined;
  const undoTo =
    event === 'undo_observed_submit' ? await undoStateOf(tx, row.id, actor) : undefined;
  const revertTo = event === 'undo_email_outcome' ? await revertStateOf(tx, row.id) : undefined;
  const systemSkipReason =
    event === 'undo_system_skip' ? await systemSkipReasonOf(tx, row.id) : undefined;
  const result = transition(
    {
      id: row.id,
      userId: row.userId,
      state: row.state as ApplicationState,
      lane: row.lane === null ? null : LaneSchema.parse(row.lane),
    },
    {
      event,
      actor,
      ...(input.reason ? { reason: input.reason } : {}),
      ...(resumeTo ? { resumeTo } : {}),
      ...(undoTo ? { undoTo } : {}),
      ...(revertTo ? { revertTo } : {}),
      ...(systemSkipReason ? { systemSkipReason } : {}),
      ...(input.emailEventId ? { emailEventId: input.emailEventId } : {}),
    },
  );

  if (result.to === 'submitted' && !(await hasSnapshot(tx, row.id))) {
    throw new SnapshotRequiredError(row.id);
  }

  await tx.execute(sql`SELECT set_config('app.state_transition', ${row.id}, true)`);
  // A demoted Auto application is One-tap from now on (T-409): the lane moves with the state, so
  // entering auto_ready again can never start another runner attempt.
  // A taken-back system skip (T-956) is the person's own One-tap review, never automatic again.
  const oneTap = event === 'demote_lane' || event === 'undo_system_skip';
  await tx
    .update(applications)
    .set({ state: result.to, ...(oneTap ? { lane: 'one_tap' } : {}) })
    .where(eq(applications.id, row.id));
  // T-956 deferral: wait until the next UTC midnight, never earlier than an existing wait (the
  // guard trigger refuses that too).
  let sendAfter: Date | null = null;
  if (event === 'defer_send') {
    const waited = await tx.execute<{ send_after: Date | string }>(sql`
      UPDATE applications a
         SET send_after = GREATEST(
               coalesce(a.send_after, '-infinity'::timestamptz),
               (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC')
       WHERE a.id = ${row.id}
       RETURNING a.send_after`);
    const at = waited.rows[0]?.send_after;
    sendAfter = at === undefined ? null : new Date(at);
  }
  await tx.execute(sql`SELECT set_config('app.state_transition', '', true)`);
  // T-708: an approval stores the fingerprint of everything the fill reads, so approvalIsCurrent
  // can tell when an input was changed or deleted afterwards.
  if (result.to === 'approved') {
    await tx.execute(sql`
      UPDATE applications a SET approval_inputs = ${APPROVAL_INPUTS} WHERE a.id = ${row.id}`);
  }

  const eventId = await insertEvent(
    tx,
    row.userId,
    row.id,
    result,
    input.trace.traceId,
    input.clientKey ?? null,
    input.approvalId ?? null,
  );
  // Only a first arrival is a ready latency: a deferral stays put, and an undone skip is days later.
  const arrived = event !== 'defer_send' && event !== 'undo_system_skip';
  if (arrived && (result.to === 'awaiting_review' || result.to === 'auto_ready'))
    await observeReadyLatency(tx, row.id, result.to === 'auto_ready' ? 'auto' : 'review');
  for (const effect of result.effects) {
    if (effect.topic === 'workflow.submit') {
      await enqueueSend(tx, row, { eventId, trace: input.trace });
      continue;
    }
    await enqueueOutbox(tx, {
      userId: row.userId,
      topic: effect.topic,
      payload: effect.payload,
      trace: input.trace,
      idempotencyKey: `${eventId}:${effect.topic}`,
    });
  }
  // T-956 AC 3 (later day): a waiting application gets one row that can not be claimed before its
  // day. An Auto send gets its submit, and the send path checks everything again and skips a job
  // that closed meanwhile. A drafted application gets its preparation, which places it again.
  if (sendAfter !== null) {
    const ids = { applicationId: row.id, userId: row.userId };
    if (result.to === 'auto_ready')
      await enqueueSend(tx, row, { eventId, trace: input.trace, availableAt: sendAfter });
    else
      await enqueueOutbox(tx, {
        userId: row.userId,
        trace: input.trace,
        availableAt: sendAfter,
        topic: 'workflow.prepare_answers',
        payload: ids,
        idempotencyKey: `${eventId}:workflow.prepare_answers`,
      });
  }
  // An email-outcome undo returns to `submitted` without a new submit: nothing to meter.
  if (result.to === 'submitted' && result.event !== 'undo_email_outcome') {
    // Metered in the same transaction as the act (T-508 section 8); once per application.
    const counted = await recordUsage(tx, {
      userId: row.userId,
      meter: 'applications_submitted',
      quantity: 1,
      sourceId: row.id,
      at: new Date(),
    });
    // Already billed, then undone (credit flagged), now submitted again: cancel that credit.
    if (!counted) {
      await cancelOpenUsageCredit(tx, {
        userId: row.userId,
        applicationId: row.id,
        actor,
        traceId: input.trace.traceId,
      });
    }
  }
  // T-969 AC 4: the employer's copy closes in the same transaction as the withdrawal, whoever calls.
  if (result.event === 'withdraw') await closeCopy(tx, row, result.actor, input.trace.traceId);
  if (result.event === 'undo_observed_submit') {
    // The submit did not really happen: it must not be billed (T-508).
    const voided = await voidUsage(tx, row.userId, 'applications_submitted', row.id);
    if (voided === 'already_sent') {
      await tx.insert(auditEvents).values({
        userId: row.userId,
        actor: result.actor,
        action: 'billing.usage_credit_needed',
        targetType: 'application',
        targetId: row.id,
        reason: 'policy',
        traceId: input.trace.traceId,
      });
    }
  }
  return { ...result, applicationId: row.id, eventId, replayed: false };
}

/**
 * T-718 §4.1: time from the latest entry into `queued` to now (the transaction's start, which is
 * also the new event's created_at), recorded only after the transaction commits.
 */
async function observeReadyLatency(tx: Tx, applicationId: string, lane: ReviewReadyLane) {
  const observe = reviewReadyObserver();
  if (observe === null) return;
  const r = await tx.execute<{ s: number | null }>(sql`
    SELECT extract(epoch FROM now() - max(e.created_at))::float8 AS s
      FROM application_events e
     WHERE e.application_id = ${applicationId} AND e.to_state = 'queued'`);
  const seconds = r.rows[0]?.s;
  if (seconds === null || seconds === undefined) return;
  afterCommit(() => {
    observe(lane, Math.max(0, seconds));
  });
}

async function insertEvent(
  tx: Tx,
  userId: string,
  applicationId: string,
  result: TransitionResult,
  traceId: string | null,
  clientKey: string | null,
  approvalId: string | null = null,
): Promise<string> {
  const [inserted] = await tx
    .insert(applicationEvents)
    .values({
      userId,
      applicationId,
      fromState: result.from,
      toState: result.to,
      event: result.event,
      actor: result.actor,
      reason: result.reason,
      traceId,
      clientKey,
      approvalId,
    })
    .returning({ id: applicationEvents.id });
  if (inserted === undefined) throw new Error('application_events insert returned no row');
  return inserted.id;
}

export interface ApplicationHead {
  readonly state: ApplicationState;
  /** The most recent application_events row, if any. */
  readonly lastEvent: { readonly event: string; readonly actor: string } | null;
}

/**
 * T-810: the event behind the application's current draft attempt, the latest event that wrote a
 * `workflow.draft` row, derived from core's DRAFT_START (the rule effectsFor applies). A
 * draft run started for any older event is stale: the user or a later move superseded it, so it
 * must not draft. Null when no such event exists.
 */
export async function latestDraftStartEventId(
  tx: Tx,
  applicationId: string,
): Promise<string | null> {
  const [row] = await tx
    .select({ id: applicationEvents.id })
    .from(applicationEvents)
    .where(
      and(
        eq(applicationEvents.applicationId, applicationId),
        or(
          inArray(applicationEvents.toState, [...DRAFT_START.anyEventTo]),
          ...DRAFT_START.eventTo.map((e) =>
            and(eq(applicationEvents.event, e.event), eq(applicationEvents.toState, e.to)),
          ),
        ),
      ),
    )
    .orderBy(desc(applicationEvents.createdAt), desc(applicationEvents.id))
    .limit(1);
  return row?.id ?? null;
}

/** Current state and latest event of one application (idempotent workflow steps use this). */
export async function readApplicationHead(
  tx: Tx,
  applicationId: string,
): Promise<ApplicationHead | null> {
  const [row] = await tx
    .select({ state: applications.state })
    .from(applications)
    .where(eq(applications.id, applicationId));
  if (row === undefined) return null;
  const [last] = await tx
    .select({ event: applicationEvents.event, actor: applicationEvents.actor })
    .from(applicationEvents)
    .where(eq(applicationEvents.applicationId, applicationId))
    .orderBy(desc(applicationEvents.createdAt), desc(applicationEvents.id))
    .limit(1);
  return { state: row.state as ApplicationState, lastEvent: last ?? null };
}
