/**
 * Deterministic assembly for a follow-up (T-603). The model writes the greeting and the middle;
 * this adds the opening line that cites the interview or the application (its date comes from our
 * own records, never from the model), then hands over to the outreach assembly for the sign-off,
 * sender identity and opt-out line that every message carries.
 */
import {
  assembleOutreach,
  type AssembledOutreach,
  type OutreachRecipient,
  type OutreachSender,
} from '../outreach/assemble.js';
import { GREETING_TOKEN, type GeneratedOutreach } from '../outreach/check.js';
import type { FollowUpTarget } from './select.js';

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export function longDate(d: Date): string {
  return `${MONTHS[d.getUTCMonth()] ?? ''} ${String(d.getUTCDate())}, ${String(d.getUTCFullYear())}`;
}

/** The sentence that says which interview or application this is about. */
export function openingLine(t: FollowUpTarget): string {
  const when = longDate(t.anchor);
  return t.kind === 'thank_you'
    ? `Thank you for taking the time to speak with me on ${when} about the ${t.jobTitle} role at ${t.companyName}.`
    : `I applied for the ${t.jobTitle} role at ${t.companyName} on ${when} and wanted to follow up.`;
}

/** Puts the opening line straight after the greeting line; the model's text follows it. */
export function withOpening(draft: GeneratedOutreach, t: FollowUpTarget): GeneratedOutreach {
  const body = draft.body.trim();
  const end = body.indexOf('\n');
  const greeting = end === -1 ? body : body.slice(0, end).trim();
  const rest = end === -1 ? '' : body.slice(end).trim();
  if (!greeting.includes(GREETING_TOKEN)) throw new Error('the draft has no greeting line');
  return {
    ...draft,
    body: `${greeting}\n\n${openingLine(t)}${rest === '' ? '' : `\n\n${rest}`}`,
  };
}

export function assembleFollowUp(
  draft: GeneratedOutreach,
  t: FollowUpTarget,
  recipient: OutreachRecipient,
  sender: OutreachSender,
  optOutUrl: string,
): AssembledOutreach {
  return assembleOutreach(withOpening(draft, t), recipient, sender, optOutUrl);
}
