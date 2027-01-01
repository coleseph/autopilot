/**
 * What kind of page this is (T-754 D11). Only a page the adapter positively recognises as a form
 * step is ever filled. A sign-in, sign-up, password or code page is recognised here, without an
 * adapter and before one is asked, on every system (ADR-0040 limit 3). Anything else is `unknown`
 * and gets nothing.
 */
import { detectChallenges, stoppingChallenges } from '../dom/challenges.js';
import type { DomSnapshot, SnapshotControl } from '../dom/snapshot.js';

/** Password and code fields. Looked for before anything else is read (D8). */
export const ACCOUNT_SELECTOR =
  'input[type="password"],input[autocomplete~="one-time-code"],input[autocomplete~="current-password"],input[autocomplete~="new-password"]';

export type PageKind = 'form_step' | 'account' | 'confirmation' | 'check' | 'unknown';

const ACCOUNT_AUTOCOMPLETE =
  /(^|\s)(current-password|new-password|one-time-code|username|webauthn)(\s|$)/;
const ACCOUNT_NAMES =
  /(^|[^a-z])(passw(or)?d|passcode|otp|one[-_ ]?time|verification[-_ ]?code|security[-_ ]?code|mfa|2fa|totp|login|signin|sign[-_]in|signup|sign[-_]up|username)([^a-z]|$)/;
const ACCOUNT_LABELS =
  /\b(password|passcode|verification code|security code|one-time code|authentication code|code we sent|enter the code)\b/;

/** True for a control that belongs to signing in, signing up or proving who you are. */
export function isAccountControl(c: SnapshotControl): boolean {
  if (c.type === 'password') return true;
  if (ACCOUNT_AUTOCOMPLETE.test(c.autocomplete.toLowerCase())) return true;
  if (ACCOUNT_NAMES.test(`${c.name} ${c.id}`.toLowerCase())) return true;
  return ACCOUNT_LABELS.test(c.label.toLowerCase());
}

/** A page with any account control is an account page, visible or not: nothing on it is ours. */
export function isAccountPage(snap: DomSnapshot): boolean {
  return snap.controls.some(isAccountControl);
}

export interface PageKindSpec {
  /** The adapter's own markers. Null when it does not recognise the page. */
  pageKind(snap: DomSnapshot): 'form_step' | 'confirmation' | null;
}

/**
 * Account first, then a check that stops (T-954; a passive one does not, T-889), then the adapter.
 * A throwing adapter counts as not recognising the page.
 */
export function pageKindOf(snap: DomSnapshot, spec: PageKindSpec): PageKind {
  if (isAccountPage(snap)) return 'account';
  if (stoppingChallenges(detectChallenges(snap), true).length > 0) return 'check';
  try {
    return spec.pageKind(snap) ?? 'unknown';
  } catch {
    return 'unknown';
  }
}
