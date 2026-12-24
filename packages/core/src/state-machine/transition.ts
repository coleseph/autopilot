/**
 * `transition()`: the pure decision half of every application state change
 * (T-107). It validates the edge and lists the side effects; the database half
 * (`@autopilot/db` applyTransition) writes the row, the event and the outbox in
 * one transaction. Nothing else may decide a state change.
 */
import {
  GHOST_AFTER_DAYS,
  SKIP_REASONS,
  type Actor,
  type ApplicationEvent,
  type ApplicationState,
  type Lane,
  type OutboxPayload,
  type OutboxTopic,
  type TransitionReason,
} from '@autopilot/contracts';
import { LANE_TARGET, PRE_SUBMIT_STATES, REVIEW_STATES, TRANSITIONS } from './table.js';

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
const SKIP_REASON_SET: ReadonlySet<TransitionReason> = new Set(SKIP_REASONS);
const REVISE_REASONS: ReadonlySet<TransitionReason> = new Set(['draft_edited', 'answers_changed']);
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
    return input.undoTo === 'approved' ? 'awaiting_review' : input.undoTo;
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
const PREPARE_ON: ReadonlySet<ApplicationState> = new Set(['awaiting_review', 'manual_prep']);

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
  // Only on entering the lane: a resume after needs-you or an undo keeps the user's answers.
  if (event === 'route_to_lane' && PREPARE_ON.has(to))
    effects.push({ topic: 'workflow.prepare_answers', payload: ids });
  if (to === 'auto_ready')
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
    if (isUser && REVIEW.has(from) && (reason === null || !SKIP_REASON_SET.has(reason)))
      throw new InvalidTransitionError('reason_required', from, event);
    if (reason !== null && SKIP_REASON_SET.has(reason) && !isUser)
      throw new InvalidTransitionError('actor_not_allowed', from, event);
  } else if (reason !== null && SKIP_REASON_SET.has(reason)) {
    throw new InvalidTransitionError('reason_not_allowed', from, event);
  }
  if (event !== 'revise' && reason !== null && REVISE_REASONS.has(reason))
    throw new InvalidTransitionError('reason_not_allowed', from, event);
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
