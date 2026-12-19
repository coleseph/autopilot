/**
 * Deterministic assembly after the model (T-604 section 8.3). The model never sees the recipient's
 * name or address; this fills the greeting, adds the sign-off, the sender identity line and the
 * opt-out line to EVERY draft (CAN-SPAM identity and opt-out), and builds the T-607 DraftSpec.
 */
import { DraftSpec } from '../drafts.js';
import { GREETING_TOKEN, type GeneratedOutreach } from './check.js';

export interface OutreachSender {
  readonly displayName: string;
  /** The address the user sends from. */
  readonly fromEmail: string;
  /** Shown only when the user chose to. */
  readonly city: string | null;
}

export interface OutreachRecipient {
  readonly name: string | null;
  readonly email: string | null;
}

export const OPT_OUT_LINE = (url: string): string =>
  `If you'd rather not hear from me, just reply "no thanks" and I won't write again. ` +
  `To opt out of all messages sent through Autopilot: ${url}`;

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** The first token of a name, only if it looks like a name; otherwise "there". */
export function greetingName(name: string | null): string {
  if (name === null) return 'there';
  const first = oneLine(name).split(' ')[0] ?? '';
  if (first.length === 0 || first.length > 40) return 'there';
  for (const ch of first) {
    const letter = ch.toLowerCase() !== ch.toUpperCase();
    if (!letter && ch !== '-' && ch !== "'" && ch !== '’' && ch !== '.') return 'there';
  }
  return first;
}

export interface AssembledOutreach {
  readonly subject: string;
  readonly body: string;
}

export function assembleOutreach(
  draft: GeneratedOutreach,
  recipient: OutreachRecipient,
  sender: OutreachSender,
  optOutUrl: string,
): AssembledOutreach {
  if (!optOutUrl.startsWith('https://')) throw new Error('the opt-out link must be https');
  const body = draft.body.trim().replaceAll(GREETING_TOKEN, greetingName(recipient.name));
  const identity = [oneLine(sender.displayName), oneLine(sender.fromEmail)];
  if (sender.city !== null && oneLine(sender.city) !== '') identity.push(oneLine(sender.city));
  return {
    subject: oneLine(draft.subject),
    body: `${body}\n\nThanks,\n${oneLine(sender.displayName)}\n\n${identity.join(' · ')}\n\n${OPT_OUT_LINE(optOutUrl)}`,
  };
}

/** A pending-action draft for the T-607 runner. A contact with no address gets no draft. */
export function toDraftSpec(
  assembled: AssembledOutreach,
  recipient: OutreachRecipient,
  factIds: readonly string[],
): DraftSpec | null {
  if (recipient.email === null) return null;
  return DraftSpec.parse({
    kind: 'email',
    channel: 'mailto',
    recipientName: recipient.name,
    recipientEmail: recipient.email,
    subject: assembled.subject,
    body: assembled.body,
    factIds: [...new Set(factIds)],
  });
}
