/**
 * The 7-day readable copy of a way 1 reply (T-1015 part 2, docs/design/T-1013.md section 5, Security's
 * ruling of 2027-01-01). Decides whether a message may have one, and what goes in it. Plain text only:
 * no HTML, attachment, link target or image. Nothing here reads or opens a stored copy.
 */
import type { RawMail } from './raw-mail.js';

/** A copy holds at most this much text. */
export const COPY_TEXT_BYTES = 100_000;
/** A copy may be read for this long after the message arrived; the app checks it, the bucket is the backstop. */
export const COPY_READABLE_DAYS = 7;

/** The words of a sign-in, code or reset message, in the subject or the text. */
const SIGN_IN_WORDS =
  /\b(verification|verify|security|one[- ]time|login|log[- ]in|sign[- ]in|confirmation|confirm|access|authentication|authenticate|passcode|otp|pin|password|reset|magic link|2fa|two[- ]factor)\b/i;
/** A run of 4 to 10 digits or a code written in groups (`123-456`, `AB12-CD34`). */
const CODE_SHAPE = /\b\d{4,10}\b|\b[A-Z0-9]{3,5}[- ][A-Z0-9]{3,5}\b/;
const RESET_LINK =
  /\b(reset|verify|confirm|activate|sign[- ]?in|log[- ]?in)[^\s]{0,40}https?:|https?:\/\/\S*(reset|verify|confirm|token|magic|otp)\S*/i;

/**
 * Any sign of a sign-in code, whatever the classifier decided: the words of a sign-in next to a code,
 * or a link that resets, verifies or signs in. Errs toward "yes": a message wrongly refused has no
 * copy and is still forwarded.
 */
export function looksLikeSignInMail(subject: string, text: string): boolean {
  const all = `${subject}\n${text.slice(0, COPY_TEXT_BYTES)}`;
  if (RESET_LINK.test(all)) return true;
  return SIGN_IN_WORDS.test(all) && CODE_SHAPE.test(all);
}

/** What the sorter needs to decide, besides the message itself. */
export interface CopyCase {
  readonly way: 'application' | 'forwarding';
  /** The message passed the virus and spam checks, or is mail SES may not judge (a hiring system). */
  readonly clean: boolean;
  /** Where the message stands in the database; only a message on its way, or a rejection kept for the summary. */
  readonly state: 'sorted' | 'waiting' | 'held';
  readonly heldReason: string | null;
  readonly category: string;
  readonly mail: RawMail | null;
}

/** May this message have a readable copy? Way 1 only, clean, not held (but a rejection kept for the summary). */
export function mayHaveCopy(c: CopyCase): boolean {
  if (c.way !== 'application' || !c.clean || c.mail === null) return false;
  if (c.category === 'verification_code') return false;
  if (c.state === 'sorted') return false;
  if (c.state === 'held' && !(c.heldReason === 'rejection' && c.category === 'rejection'))
    return false;
  return !looksLikeSignInMail(c.mail.subject, c.mail.text);
}

/** The text that is sealed: sender as the mail says, subject, and the plain text cut at 100 KB. */
export interface ReadableCopy {
  readonly v: 1;
  readonly fromName: string;
  readonly fromAddress: string;
  readonly subject: string;
  readonly text: string;
}

export function readableCopyOf(mail: RawMail): ReadableCopy {
  return {
    v: 1,
    fromName: mail.from?.name ?? '',
    fromAddress: mail.from?.address ?? '',
    subject: mail.subject,
    text: Buffer.from(mail.text, 'utf8').subarray(0, COPY_TEXT_BYTES).toString('utf8'),
  };
}

/** What makes and stores a copy: the production one seals it under the message's own key and writes it. */
export interface CopyMaker {
  /** The object name (random, names nobody) and the wrapped key of the message's data key. */
  make(input: {
    readonly userId: string;
    readonly messageId: string;
    readonly copy: ReadableCopy;
  }): Promise<{ readonly object: string; readonly wrapped: Uint8Array }>;
  /** Removes an object that was written but never recorded. */
  discard(object: string): Promise<void>;
}
