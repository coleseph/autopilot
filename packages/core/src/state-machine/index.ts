export {
  LANE_TARGET,
  PRE_SUBMIT_STATES,
  REVIEW_STATES,
  SYSTEM_SKIP_STATES,
  TERMINAL_STATES,
  TRANSITIONS,
  type Edge,
  type Target,
} from './table.js';
export {
  DRAFT_START,
  EMAIL_OUTCOME_ACTOR,
  EMAIL_OUTCOME_EVENTS,
  InvalidTransitionError,
  isSystemActor,
  startsDraft,
  transition,
  type ApplicationRef,
  type Effect,
  type InvalidTransitionCode,
  type TransitionInput,
  type TransitionResult,
} from './transition.js';
