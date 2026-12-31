/**
 * The small rules of the AI consent forms (T-924) that read the website's own addresses and form
 * fields, so they stay here. The words are in `@autopilot/app-client/ai-consent` (T-905).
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

export {
  ANSWER_TEXT,
  CONSENT_FAILURE_TEXT,
  TURN_ON_TEXT,
  WITHDRAWN_TEXT,
} from '@autopilot/app-client/ai-consent';
