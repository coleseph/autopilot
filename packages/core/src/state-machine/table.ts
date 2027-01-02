/**
 * The application transition table (doc 04 section 4). This file is the single
 * source of truth for which edges exist; `transition()` and the exhaustive
 * tests read it, and nothing else decides whether an edge is legal.
 */
import type { ApplicationEvent, ApplicationState, Lane } from '@autopilot/contracts';

/** States before anything has been sent to an employer (needs_you may interrupt these). */
export const PRE_SUBMIT_STATES = [
  'discovered',
  'matched',
  'queued',
  'drafting',
  'drafted',
  'awaiting_review',
  'approved',
  'auto_ready',
  'manual_prep',
] as const satisfies readonly ApplicationState[];

/**
 * Open One-tap or Manual work the user acts on (T-708): every reader of "waiting for the user"
 * uses this list, so `approved` can never be missed.
 */
export const REVIEW_STATES = [
  'awaiting_review',
  'approved',
  'manual_prep',
] as const satisfies readonly ApplicationState[];

/**
 * No event leaves these states, except two undos by the user: a rejection an employer email made
 * (`undo_email_outcome`, T-728 email outcomes E7), and a skip the system made (`undo_system_skip`,
 * T-956). Nothing the product does itself leaves them.
 */
export const TERMINAL_STATES = [
  'skipped',
  'failed_final',
  'rejected',
  'offer',
  'withdrawn',
] as const satisfies readonly ApplicationState[];

/** Where a drafted application goes, by lane (doc 04 section 5). */
export const LANE_TARGET: Record<Lane, ApplicationState> = {
  one_tap: 'awaiting_review',
  auto: 'auto_ready',
  manual: 'manual_prep',
};

/**
 * Edge targets: a fixed state, `lane` (resolved from the application's lane),
 * `resume` (back to the state that raised needs_you), `undo` (back before an observed submit),
 * `revert` (back before a move an employer email made, T-728 email outcomes E7), or `stay` (the
 * state does not change; the event is still recorded, T-956 `defer_send`).
 */
export type Target = ApplicationState | 'lane' | 'resume' | 'undo' | 'revert' | 'stay';

/** T-956: where the system may skip from, and only with SYSTEM_SKIP_REASONS (design section 6). */
export const SYSTEM_SKIP_STATES = [
  'drafted',
  'auto_ready',
] as const satisfies readonly ApplicationState[];

export interface Edge {
  readonly from: readonly ApplicationState[];
  readonly to: Target;
}

/** T-1021: the states, besides review, where a person can have sent an application themselves. */
export const SELF_SENT_FROM = [
  'auto_ready',
  'needs_you',
] as const satisfies readonly ApplicationState[];

const AFTER_SUBMIT_OPEN = ['submitted', 'acknowledged', 'assessment'] as const;

export const TRANSITIONS: Record<ApplicationEvent, Edge> = {
  match: { from: ['discovered'], to: 'matched' },
  // T-708: the user may also skip from review; transition() then requires a skip reason.
  // T-956: the system may also skip a drafted or Auto application, only with a system skip reason.
  skip: { from: ['discovered', 'matched', ...SYSTEM_SKIP_STATES, ...REVIEW_STATES], to: 'skipped' },
  queue: { from: ['discovered', 'matched'], to: 'queued' },
  start_draft: { from: ['queued'], to: 'drafting' },
  draft_ready: { from: ['drafting'], to: 'drafted' },
  route_to_lane: { from: ['drafted'], to: 'lane' },
  // T-708: only the user approves; any change to the draft or answers afterwards revises.
  approve: { from: ['awaiting_review'], to: 'approved' },
  revise: { from: ['approved'], to: 'awaiting_review' },
  // Nothing submits unapproved One-tap work (T-708).
  start_submit: { from: ['approved', 'auto_ready'], to: 'submitting' },
  submit_succeeded: { from: ['submitting'], to: 'submitted' },
  submit_failed_retryable: { from: ['submitting'], to: 'failed_retryable' },
  submit_failed_final: { from: ['submitting'], to: 'failed_final' },
  retry_submit: { from: ['failed_retryable'], to: 'submitting' },
  give_up: { from: ['failed_retryable'], to: 'failed_final' },
  // Extension-first (ADR-0002) and Manual lane: the user submits on the ATS page.
  // T-1021: the person may also say they sent it themselves from `auto_ready` (waiting for the cloud)
  // and `needs_you` (the cloud stopped at a check, a code or a login); transition() requires the
  // reason `user_reported` from those two. Never from `submitting`: the click may have happened.
  mark_submitted_manually: { from: [...REVIEW_STATES, ...SELF_SENT_FROM], to: 'submitted' },
  // T-408: back to where an extension-observed submit came from. The database half only offers
  // `undoTo` when the latest event is that observed submit, by the same user (applyTransition).
  undo_observed_submit: { from: ['submitted'], to: 'undo' },
  undo_email_outcome: {
    from: ['acknowledged', 'assessment', 'interview_requested', 'rejected'],
    to: 'revert',
  },
  raise_needs_you: { from: PRE_SUBMIT_STATES, to: 'needs_you' },
  // T-409: Auto stops before the click (preflight, challenge, refusal, retries spent). The
  // database half also sets the lane to one_tap, so the application is never Auto again.
  demote_lane: { from: ['auto_ready'], to: 'awaiting_review' },
  // T-409: a challenge after the Auto click. Resolves back to awaiting_review (One-tap), never auto.
  submit_interrupted: { from: ['submitting'], to: 'needs_you' },
  resolve_needs_you: { from: ['needs_you'], to: 'resume' },
  // T-956: today's limit is reached; the application waits in place and send_after moves later.
  defer_send: { from: SYSTEM_SKIP_STATES, to: 'stay' },
  // T-956 condition 3: the person takes back a system skip, into their own One-tap review.
  undo_system_skip: { from: ['skipped'], to: 'awaiting_review' },
  // The user may withdraw anything still open, except mid-submit.
  withdraw: {
    from: [
      ...PRE_SUBMIT_STATES,
      'needs_you',
      'failed_retryable',
      ...AFTER_SUBMIT_OPEN,
      'interview_requested',
      'interviewing',
      'ghosted',
    ],
    to: 'withdrawn',
  },
  acknowledge: { from: ['submitted'], to: 'acknowledged' },
  assessment_received: { from: ['submitted', 'acknowledged'], to: 'assessment' },
  interview_requested: { from: [...AFTER_SUBMIT_OPEN, 'ghosted'], to: 'interview_requested' },
  interview_scheduled: { from: ['interview_requested'], to: 'interviewing' },
  rejected: {
    from: [...AFTER_SUBMIT_OPEN, 'interview_requested', 'interviewing', 'ghosted'],
    to: 'rejected',
  },
  offer_received: {
    from: [...AFTER_SUBMIT_OPEN, 'interview_requested', 'interviewing'],
    to: 'offer',
  },
  ghost_timeout: { from: AFTER_SUBMIT_OPEN, to: 'ghosted' },
};
