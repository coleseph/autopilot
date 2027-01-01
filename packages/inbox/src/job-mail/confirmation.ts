/**
 * Gmail's own confirmation of a forwarding address (T-1017, docs/design/T-1013.md section 8, ADR-0043).
 * The one email code we may show: once, to the signed-in person who started the set-up. This file only
 * decides whether a message is that confirmation and reads the code out of it. It never reads the link,
 * returns nothing but the code, and is the only place that looks for one. The caller checks the rest:
 * that the set-up is open, that it has shown no code yet, and who the reader is.
 *
 * Google's word comes from SES, never from the message: the From line is only what a sender writes.
 * DMARC PASS with google.com in From means Google's own signature (or SPF) stands behind it, and google.com
 * publishes a reject policy, so a stranger cannot pass as it.
 */
import { canonicalMailbox } from './address.js';
import type { RawMail } from './raw-mail.js';

/** Where Gmail's forwarding confirmations come from. */
export const GMAIL_CONFIRMATION_SENDER = 'forwarding-noreply@google.com';

const SUBJECT =
  /^Gmail Forwarding Confirmation - Receive Mail from ([^\s<>"']{1,254}@[^\s<>"']{1,254})\s*$/iu;
const CODE = /confirmation code:?\s*(\d{6,12})\b/iu;

export interface ConfirmationInput {
  readonly mail: Pick<RawMail, 'from' | 'subject' | 'text'>;
  /** SES's DMARC verdict is PASS for the domain in From. */
  readonly dmarcPass: boolean;
  /** True for the person's own account mailbox (canonical form). The confirmation must name it, and no other. */
  readonly isAccount: (canonicalMailbox: string) => boolean;
}

/** The code, or null when the message is not Gmail's confirmation for this person's account. */
export function readGmailConfirmation(input: ConfirmationInput): { readonly code: string } | null {
  const { mail } = input;
  if (!input.dmarcPass) return null;
  if (mail.from?.address.toLowerCase() !== GMAIL_CONFIRMATION_SENDER) return null;
  const named = SUBJECT.exec(mail.subject.trim())?.[1];
  if (named === undefined) return null;
  if (!input.isAccount(canonicalMailbox(named))) return null;
  const code = CODE.exec(mail.text)?.[1];
  return code === undefined ? null : { code };
}
