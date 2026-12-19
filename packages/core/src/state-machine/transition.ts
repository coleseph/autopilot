/**
 * `transition()`: the pure decision half of every application state change
 * (T-107). It validates the edge and lists the side effects; the database half
 * (`@autopilot/db` applyTransition) writes the row, the event and the outbox in
 * one transaction. Nothing else may decide a state change.
 */
import {
  GHOST_AFTER_DAYS,
  type Actor,
  type ApplicationEvent,
  type ApplicationState,
  type Lane,
  type OutboxPayload,
  type OutboxTopic,
  type TransitionReason,
} from '@autopilot/contracts';
import { LANE_TARGET, PRE_SUBMIT_STATES, TRANSITIONS } from './table.js';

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
}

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
  | 'undo_not_allowed';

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
const UNDO_TARGETS: ReadonlySet<ApplicationState> = new Set(['awaiting_review', 'manual_prep']);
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
    return input.resumeTo;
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
    return input.undoTo;
  }
  return edge.to;
}

/** Lane targets whose answers are prepared for the user (T-408 part 3a-2). */
const PREPARE_ON: ReadonlySet<ApplicationState> = new Set(['awaiting_review', 'manual_prep']);

function effectsFor(
  app: ApplicationRef,
  event: ApplicationEvent,
  to: ApplicationState,
  reason: TransitionReason | null,
): Effect[] {
  const ids = { applicationId: app.id, userId: app.userId };
  const effects: Effect[] = [];
  if (to === 'queued') effects.push({ topic: 'workflow.draft', payload: ids });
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
  if (NOTIFY_ON.has(to))
    effects.push({ topic: 'notify.status_change', payload: { ...ids, toState: to } });
  return effects;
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
  return {
    from: app.state,
    to,
    event: input.event,
    actor: input.actor,
    reason,
    effects: effectsFor(app, input.event, to, reason),
  };
}
