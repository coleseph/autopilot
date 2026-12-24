/**
 * Words and small rules for the AI consent screens (T-924, docs/design/T-924.md sections 5 and 6).
 * Allow and Not now are equal choices: same size, same place in the page, neither pre-selected.
 */
import { AiConsentAnswer } from '@autopilot/contracts';

/** Where an answer may return the person to; anything else goes to Today. */
export const RETURN_PATHS = ['/', '/onboarding', '/settings/privacy'] as const;

export function safeReturn(value: unknown): string {
  return typeof value === 'string' && (RETURN_PATHS as readonly string[]).includes(value)
    ? value
    : '/';
}

/** The answer and disclosure version from a consent form; undefined when either is not valid. */
export function parseConsentForm(
  answer: unknown,
  version: unknown,
): { answer: AiConsentAnswer; version: number } | undefined {
  const a = AiConsentAnswer.safeParse(answer);
  const v = typeof version === 'string' && /^[1-9][0-9]{0,5}$/.test(version) ? Number(version) : 0;
  return a.success && v > 0 ? { answer: a.data, version: v } : undefined;
}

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
