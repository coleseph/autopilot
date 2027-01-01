/**
 * One bounce for a closed address (T-1016 section 8). The gate turns the mail away and stores nothing; when it
 * is plainly a person's or a hiring system's own mail to an address we gave and closed, SES may answer it once
 * with `SendBounce`. Mail that could be bulk, automatic, a list or forged gets nothing: a bounce to a forged
 * sender is backscatter. This file only decides; the gate hands over SES's id, our address and a keyed hash of
 * the sender, and no sender address is kept.
 */
import { addressesIn, valuesOf, type GateMail } from './gate.js';

export interface BounceRequest {
  /** SES's id of the message; `SendBounce` needs only this. */
  readonly sesId: string;
  /** Our address that the mail was for. */
  readonly to: string;
  /** Keyed hash of the envelope sender, under a label of its own (it compares with nothing else). */
  readonly senderHash: string;
}

export const hostOf = (address: string): string =>
  address.trim().toLowerCase().split('@').at(-1) ?? '';

/** The envelope host is the `From` domain or a host below it. */
function aligned(envelopeFrom: string, from: string): boolean {
  const e = hostOf(envelopeFrom);
  const f = hostOf(from);
  return e !== '' && f !== '' && (e === f || e.endsWith(`.${f}`));
}

/**
 * Whether one bounce may be asked for. All must hold: DMARC passes; the envelope sender is not empty and is in
 * the `From` domain or below it; exactly one `From` with one address; no `Auto-Submitted` other than `no`;
 * no `Precedence` of `bulk`, `list` or `junk`; no `List-Id`.
 */
export function bounceWanted(mail: GateMail, dmarcPass: boolean): boolean {
  if (!dmarcPass || mail.headersTruncated || mail.envelopeFrom.trim() === '') return false;
  const from = valuesOf(mail, 'from');
  if (from.length !== 1) return false;
  const named = addressesIn(from[0] ?? '');
  if (named.length !== 1 || !aligned(mail.envelopeFrom, named[0] ?? '')) return false;
  if (valuesOf(mail, 'list-id').length > 0) return false;
  if (valuesOf(mail, 'auto-submitted').some((v) => v.trim().toLowerCase() !== 'no')) return false;
  return !valuesOf(mail, 'precedence').some((v) =>
    ['bulk', 'list', 'junk'].includes(v.trim().toLowerCase()),
  );
}

/**
 * What one bounce a day is counted on: our closed address and the envelope host, not the envelope sender,
 * since many systems use a new sender for every message. Hashed by the caller; never kept in the clear.
 */
export const bounceLimitKey = (to: string, envelopeFrom: string): string =>
  `${to.trim().toLowerCase()}\n${hostOf(envelopeFrom)}`;
