/**
 * Words for the AI consent screens (T-924, docs/design/T-924.md sections 5 and 6), shared by the
 * website and the phone (T-905). Allow and Not now are equal choices on every screen.
 */

export const CONSENT_FAILURE_TEXT = {
  signed_out: 'Your session has ended. Sign in again.',
  invalid: 'The AI details changed while this page was open. Read them again, then choose.',
  not_found: 'Something went wrong on our side. Try again in a moment.',
  limit_reached: 'Something went wrong on our side. Try again in a moment.',
  unavailable: 'Something went wrong on our side. Try again in a moment.',
  step_up_required: 'Something went wrong on our side. Try again in a moment.',
  enroll_factor: 'Something went wrong on our side. Try again in a moment.',
} as const;

export const ANSWER_TEXT = {
  granted: 'AI is on. Drafts, matching and interview prep can use your profile text.',
  declined: 'AI is off. Everything that does not need it keeps working.',
} as const;

export const WITHDRAWN_TEXT =
  'AI is off. We deleted your profile embeddings. Drafts we already made stay until you delete them.';

/** The line a screen shows in place of an AI action while AI is off. */
export const TURN_ON_TEXT = 'Turn on AI to use this.';
