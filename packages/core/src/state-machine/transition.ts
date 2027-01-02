/**
 * `transition()`: the pure decision half of every application state change
 * (T-107). It validates the edge and lists the side effects; the database half
 * (`@autopilot/db` applyTransition) writes the row, the event and the outbox in
 * one transaction. Nothing else may decide a state change.
 */
import {
  GHOST_AFTER_DAYS,
  SKIP_REASONS,
  SYSTEM_SKIP_REASONS,
  UNDOABLE_SYSTEM_SKIP_REASONS,
  type Actor,
  type ApplicationEvent,
  type ApplicationState,
  type EmployerStage,
  type Lane,
  type OutboxPayload,
  type OutboxTopic,
  type TransitionReason,
} from '@autopilot/contracts';
import {
  LANE_TARGET,
  PRE_SUBMIT_STATES,
  REVIEW_STATES,
  SELF_SENT_FROM,
  SYSTEM_SKIP_STATES,
  TRANSITIONS,
} from './table.js';

export interface ApplicationRef {
  readonly id: string;
  readonly userId: string;
  readonly state: ApplicationState;
  readonly lane: Lane | null;
}

export interface TransitionInput {
  readonly event: ApplicationEvent;
  readonly actor: Actor;
  readonly reason?: TransitionReason;
  /** For resolve_needs_you: the state that raised needs_you (from application_events). */
  readonly resumeTo?: ApplicationState;
  /** For undo_observed_submit: the state before the observed submit (from application_events). */
  readonly undoTo?: ApplicationState;
  /** For undo_email_outcome: the state before the email's move (from application_events). */
  readonly revertTo?: ApplicationState;
  /** T-728: the employer email behind an EMAIL_OUTCOME_ACTOR move; required for that actor only. */
  readonly emailEventId?: string;
  /**
   * For undo_system_skip: the reason of the system skip being taken back, read by the database half
   * from the latest application_events row. Absent when that row is not a system skip.
   */
  readonly systemSkipReason?: TransitionReason;
}

/**
 * T-728 email outcomes: the only actor that moves an application on an employer email. Transition
 * actors are user, worker, agent or system (contracts ActorSchema), so the Gmail worker's linker is
 * `worker:email_outcome`; its audit event uses the audit actor `system:email_outcome`.
 */
export const EMAIL_OUTCOME_ACTOR = 'worker:email_outcome';
/** The events an employer email may fire (design E1); each carries reason `email_signal`. */
export const EMAIL_OUTCOME_EVENTS: ReadonlySet<ApplicationEvent> = new Set<ApplicationEvent>([
  'acknowledge',
  'assessment_received',
  'interview_requested',
  'rejected',
]);

/**
 * T-969 condition 3: the only actor that moves an application on an employer's hiring stage, and the
 * one event each stage fires. It gives no reason, and the edges of the table keep it from moving an
 * application backwards or out of `withdrawn`.
 */
export const EMPLOYER_STAGE_ACTOR = 'worker:employer_stage';
export const EMPLOYER_STAGE_EVENTS: Readonly<Record<EmployerStage, ApplicationEvent>> =
  Object.freeze({
    reviewing: 'acknowledge',
    interview: 'interview_requested',
    offer: 'offer_received',
    rejected: 'rejected',
  });
const STAGE_EVENTS: ReadonlySet<ApplicationEvent> = new Set(Object.values(EMPLOYER_STAGE_EVENTS));

export type Effect = {
  [T in OutboxTopic]: { readonly topic: T; readonly payload: Omit<OutboxPayload<T>, 'trace'> };
}[OutboxTopic];

export interface TransitionResult {
  readonly from: ApplicationState;
  readonly to: ApplicationState;
  readonly event: ApplicationEvent;
  readonly actor: Actor;
  readonly reason: TransitionReason | null;
  readonly effects: readonly Effect[];
}

export type InvalidTransitionCode =
  | 'edge_not_allowed'
  | 'lane_required'
  | 'resume_state_invalid'
  | 'reason_required'
  | 'reason_not_allowed'
  | 'actor_not_allowed'
  | 'undo_not_allowed'
  | 'revert_not_allowed';

/** T-956: the actors that may make system moves (skips, deferrals): never a user or an agent. */
export function isSystemActor(actor: Actor): boolean {
  return actor === 'system' || actor.startsWith('worker:');
}

export class InvalidTransitionError extends Error {
  constructor(
    readonly code: InvalidTransitionCode,
    readonly from: ApplicationState,
    readonly event: ApplicationEvent,
  ) {
    super(`invalid transition: ${event} from ${from} (${code})`);
    this.name = 'InvalidTransitionError';
  }
}

const PRE_SUBMIT: ReadonlySet<ApplicationState> = new Set(PRE_SUBMIT_STATES);
const REVIEW: ReadonlySet<ApplicationState> = new Set(REVIEW_STATES);
const UNDO_TARGETS: ReadonlySet<ApplicationState> = new Set([
  'awaiting_review',
  'approved',
  'manual_prep',
  // T-1021: a self-reported send from auto_ready comes back as One-tap review, never as auto_ready
  // (entering it would start a send by itself). From needs_you it comes back to needs_you, and
  // never through `resume`, which can name `submitting`.
  'auto_ready',
  'needs_you',
]);
/** Where an email-outcome undo may return to: the post-submit states an email can move from. */
const REVERT_TARGETS: ReadonlySet<ApplicationState> = new Set([
  'submitted',
  'acknowledged',
  'assessment',
  'interview_requested',
  'interviewing',
  'ghosted',
]);
// Typed to accept null and undefined, so a missing reason is simply not a member (no separate guard).
type ReasonSet = ReadonlySet<TransitionReason | null | undefined>;
const SKIP_REASON_SET: ReasonSet = new Set(SKIP_REASONS);
const SYSTEM_SKIP_SET: ReasonSet = new Set(SYSTEM_SKIP_REASONS);
/** System skip reasons that belong to `skip` alone (`job_closed` also raises needs-you, T-706). */
const SKIP_ONLY_SYSTEM_REASONS: ReasonSet = new Set(
  SYSTEM_SKIP_REASONS.filter((r) => r !== 'job_closed'),
);
const SYSTEM_SKIP_FROM: ReadonlySet<ApplicationState> = new Set(SYSTEM_SKIP_STATES);
const UNDOABLE_SKIPS: ReasonSet = new Set(UNDOABLE_SYSTEM_SKIP_REASONS);
const REVISE_REASONS: ReasonSet = new Set(['draft_edited', 'answers_changed']);
const NOTIFY_ON: ReadonlySet<ApplicationState> = new Set([
  'submitted',
  'interview_requested',
  'offer',
  'rejected',
]);

function resolveTarget(app: ApplicationRef, input: TransitionInput): ApplicationState {
  const edge = TRANSITIONS[input.event];
  if (!edge.from.includes(app.state)) {
    throw new InvalidTransitionError('edge_not_allowed', app.state, input.event);
  }
  if (edge.to === 'lane') {
    if (app.lane === null)
      throw new InvalidTransitionError('lane_required', app.state, input.event);
    return LANE_TARGET[app.lane];
  }
  if (edge.to === 'resume') {
    if (input.resumeTo === undefined || !PRE_SUBMIT.has(input.resumeTo)) {
      throw new InvalidTransitionError('resume_state_invalid', app.state, input.event);
    }
    // T-708: whatever needs-you asked for changed the answers, so an approval needs renewing.
    return input.resumeTo === 'approved' ? 'awaiting_review' : input.resumeTo;
  }
  if (edge.to === 'undo') {
    // Only the user may undo, and only back to a state the extension fills from.
    if (
      !input.actor.startsWith('user:') ||
      input.undoTo === undefined ||
      !UNDO_TARGETS.has(input.undoTo)
    ) {
      throw new InvalidTransitionError('undo_not_allowed', app.state, input.event);
    }
    // T-708: only `approve` enters `approved`, so the approval time is always the approval itself.
    return ['approved', 'auto_ready'].includes(input.undoTo) ? 'awaiting_review' : input.undoTo;
  }
  if (edge.to === 'revert') {
    // Only the user undoes an email's move, and only to the state that move started from.
    if (
      !input.actor.startsWith('user:') ||
      input.revertTo === undefined ||
      !REVERT_TARGETS.has(input.revertTo)
    ) {
      throw new InvalidTransitionError('revert_not_allowed', app.state, input.event);
    }
    return input.revertTo;
  }
  if (edge.to === 'stay') return app.state;
  if (input.event === 'undo_system_skip') {
    // Only the user takes back a skip, and only one the system made for an undoable reason.
    if (!input.actor.startsWith('user:') || !UNDOABLE_SKIPS.has(input.systemSkipReason)) {
      throw new InvalidTransitionError('undo_not_allowed', app.state, input.event);
    }
  }
  return edge.to;
}

/**
 * The transitions that write `workflow.draft`, the only place this is decided: entering `queued`
 * by any event, and (T-704) `resolve_needs_you` back to `drafting`, since the draft workflow ends
 * when it raises needs-you and the user's fix starts a new run. packages/db derives its "current
 * draft attempt" query from this (T-810), so a new draft path changes both at once.
 */
export const DRAFT_START: {
  readonly anyEventTo: readonly ApplicationState[];
  readonly eventTo: readonly { readonly event: ApplicationEvent; readonly to: ApplicationState }[];
} = Object.freeze({
  anyEventTo: Object.freeze(['queued'] as const),
  eventTo: Object.freeze([Object.freeze({ event: 'resolve_needs_you', to: 'drafting' } as const)]),
});

/** Whether a transition by `event` into `to` writes `workflow.draft` (see DRAFT_START). */
export function startsDraft(event: ApplicationEvent, to: ApplicationState): boolean {
  return (
    DRAFT_START.anyEventTo.includes(to) ||
    DRAFT_START.eventTo.some((e) => e.event === event && e.to === to)
  );
}

/** Lane targets whose answers are prepared for the user (T-408 part 3a-2). */
function effectsFor(
  app: ApplicationRef,
  event: ApplicationEvent,
  to: ApplicationState,
  reason: TransitionReason | null,
  emailEventId?: string,
): Effect[] {
  const ids = { applicationId: app.id, userId: app.userId };
  const effects: Effect[] = [];
  if (startsDraft(event, to)) effects.push({ topic: 'workflow.draft', payload: ids });
  if (event === 'approve') effects.push({ topic: 'application.approved', payload: ids });
  // T-956 part 4: the draft step prepares the answers before it places a drafted application, so
  // routing into a lane starts no second preparation. A taken-back system skip enters review
  // without having been placed, so its answers are prepared here.
  if (event === 'undo_system_skip')
    effects.push({ topic: 'workflow.prepare_answers', payload: ids });
  // T-956 part 4: the person answered what the draft step asked. Preparing again uses those
  // answers, and the step that prepares a drafted application places it afterwards.
  if (event === 'resolve_needs_you' && to === 'drafted')
    effects.push({ topic: 'workflow.prepare_answers', payload: ids });
  // A deferral (T-956) stays in auto_ready: it starts no submit now; its delayed row does on its day.
  if (to === 'auto_ready' && event !== 'defer_send')
    effects.push({ topic: 'workflow.submit', payload: { ...ids, lane: 'auto' } });
  if (to === 'needs_you' && reason !== null) {
    effects.push({ topic: 'notify.needs_you', payload: { ...ids, reason } });
  }
  if (to === 'submitted') {
    effects.push({ topic: 'workflow.ghost_timer', payload: { ...ids, days: GHOST_AFTER_DAYS } });
  }
  // T-728 condition 2: every move an email makes is announced, with its undo; never silent.
  if (emailEventId !== undefined)
    effects.push({ topic: 'notify.status_change', payload: { ...ids, toState: to, emailEventId } });
  else if (NOTIFY_ON.has(to))
    effects.push({ topic: 'notify.status_change', payload: { ...ids, toState: to } });
  return effects;
}

/**
 * T-708 rules for the review events. Only the user approves. A revise (the draft or answers
 * changed after approval) may come from the user or from a worker writing answers, never from an
 * agent or `system`, and names what changed. A user who skips from review gives a skip reason,
 * and skip reasons belong to skip only.
 */
function checkReviewEvent(
  from: ApplicationState,
  input: TransitionInput,
  reason: TransitionReason | null,
): void {
  const { event, actor } = input;
  const isUser = actor.startsWith('user:');
  if (event === 'approve' && (!isUser || reason !== null)) {
    throw new InvalidTransitionError(
      isUser ? 'reason_not_allowed' : 'actor_not_allowed',
      from,
      event,
    );
  }
  if (event === 'revise') {
    if (!isUser && !actor.startsWith('worker:'))
      throw new InvalidTransitionError('actor_not_allowed', from, event);
    if (reason === null) throw new InvalidTransitionError('reason_required', from, event);
    if (!REVISE_REASONS.has(reason))
      throw new InvalidTransitionError('reason_not_allowed', from, event);
  }
  if (event === 'skip') {
    checkSystemSkip(from, input, reason);
    if (isUser && REVIEW.has(from) && !SKIP_REASON_SET.has(reason))
      throw new InvalidTransitionError('reason_required', from, event);
    if (SKIP_REASON_SET.has(reason) && !isUser)
      throw new InvalidTransitionError('actor_not_allowed', from, event);
  } else if (SKIP_REASON_SET.has(reason) || SKIP_ONLY_SYSTEM_REASONS.has(reason)) {
    throw new InvalidTransitionError('reason_not_allowed', from, event);
  }
  if (event !== 'revise' && REVISE_REASONS.has(reason))
    throw new InvalidTransitionError('reason_not_allowed', from, event);
}

/**
 * T-956 system skips (design section 6). From drafted or auto_ready only a system actor skips, and
 * only with a system skip reason. Anywhere else the four new reasons are refused, so a review the
 * person holds is never skipped for them.
 */
function checkSystemSkip(
  from: ApplicationState,
  input: TransitionInput,
  reason: TransitionReason | null,
): void {
  if (SYSTEM_SKIP_FROM.has(from)) {
    if (!SYSTEM_SKIP_SET.has(reason))
      throw new InvalidTransitionError('reason_required', from, input.event);
    if (!isSystemActor(input.actor))
      throw new InvalidTransitionError('actor_not_allowed', from, input.event);
  } else if (SKIP_ONLY_SYSTEM_REASONS.has(reason)) {
    // The new reasons are for drafted and Auto applications only; `job_closed` keeps its T-706 use.
    throw new InvalidTransitionError('reason_not_allowed', from, input.event);
  }
}

/**
 * T-956 deferral: system actors only, always for `daily_limit`, and `daily_limit` belongs to it
 * alone. A taken-back skip carries no reason.
 */
function checkDeferAndUndo(
  from: ApplicationState,
  input: TransitionInput,
  reason: TransitionReason | null,
): void {
  if (input.event === 'defer_send') {
    if (reason !== 'daily_limit')
      throw new InvalidTransitionError('reason_required', from, input.event);
    if (!isSystemActor(input.actor))
      throw new InvalidTransitionError('actor_not_allowed', from, input.event);
  } else if (reason === 'daily_limit') {
    throw new InvalidTransitionError('reason_not_allowed', from, input.event);
  }
  if (input.event === 'undo_system_skip' && reason !== null)
    throw new InvalidTransitionError('reason_not_allowed', from, input.event);
  // T-956 part 4: only the draft step's ask (`raise_needs_you`) carries `answers_needed`.
  if (reason === 'answers_needed' && input.event !== 'raise_needs_you')
    throw new InvalidTransitionError('reason_not_allowed', from, input.event);
  checkSelfReported(from, input, reason);
}

/**
 * T-1021: "I sent it myself". Only a person says it: `user_reported`, the only reason accepted from
 * `auto_ready` and `needs_you`, and it belongs to this event alone.
 */
function checkSelfReported(
  from: ApplicationState,
  input: TransitionInput,
  reason: TransitionReason | null,
): void {
  const { event, actor } = input;
  if (event !== 'mark_submitted_manually') {
    if (reason === 'user_reported')
      throw new InvalidTransitionError('reason_not_allowed', from, event);
    return;
  }
  const selfSentOnly = (SELF_SENT_FROM as readonly ApplicationState[]).includes(from);
  if (selfSentOnly && reason !== 'user_reported')
    throw new InvalidTransitionError('reason_required', from, event);
  if (reason === 'user_reported' && !actor.startsWith('user:'))
    throw new InvalidTransitionError('actor_not_allowed', from, event);
}

/** T-969: the stage actor fires only the event of a stage, and gives no reason. */
function checkStageActor(
  from: ApplicationState,
  input: TransitionInput,
  reason: TransitionReason | null,
): void {
  if (input.actor !== EMPLOYER_STAGE_ACTOR) return;
  if (!STAGE_EVENTS.has(input.event))
    throw new InvalidTransitionError('actor_not_allowed', from, input.event);
  if (reason !== null) throw new InvalidTransitionError('reason_not_allowed', from, input.event);
}

/** Validate one state change and list its side effects. Throws InvalidTransitionError. */
export function transition(app: ApplicationRef, input: TransitionInput): TransitionResult {
  const to = resolveTarget(app, input);
  const reason = input.reason ?? null;
  if (
    (input.event === 'raise_needs_you' ||
      input.event === 'submit_interrupted' ||
      input.event === 'demote_lane') &&
    reason === null
  ) {
    throw new InvalidTransitionError('reason_required', app.state, input.event);
  }
  checkReviewEvent(app.state, input, reason);
  checkDeferAndUndo(app.state, input, reason);
  checkStageActor(app.state, input, reason);
  // T-728 email outcomes: the email actor fires only its four events, always as `email_signal`.
  if (input.actor === EMAIL_OUTCOME_ACTOR) {
    if (!EMAIL_OUTCOME_EVENTS.has(input.event))
      throw new InvalidTransitionError('actor_not_allowed', app.state, input.event);
    if (reason !== 'email_signal')
      throw new InvalidTransitionError('reason_required', app.state, input.event);
    if (input.emailEventId === undefined)
      throw new InvalidTransitionError('reason_required', app.state, input.event);
  } else if (input.emailEventId !== undefined) {
    throw new InvalidTransitionError('actor_not_allowed', app.state, input.event);
  }
  return {
    from: app.state,
    to,
    event: input.event,
    actor: input.actor,
    reason,
    effects: effectsFor(app, input.event, to, reason, input.emailEventId),
  };
}
