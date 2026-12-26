/**
 * Words and pure rules for the send approval screens (T-955, docs/design/T-955.md section 7). The
 * approval text itself comes from the API (`view.text`); this file never restates it. What lives
 * here: failure wording, reading a scope form, and which call an edit needs. The API still decides.
 */
import {
  SEND_DAILY_DEFAULT,
  SendScope,
  type SendApprovalView,
  type SendApprovalText,
} from '@autopilot/contracts';
import { compareScope } from '@autopilot/core';
import type { FailureReason } from '../outcome.js';

export const SEND_FAILURE_TEXT: Readonly<Record<FailureReason, string>> = {
  signed_out: 'You have been signed out. Sign in again to continue.',
  step_up_required: 'Confirm it is you first, then try again.',
  enroll_factor:
    'Set up an authenticator app first. It is needed to turn on or widen automatic sending.',
  limit_reached:
    'The wording changed while this page was open, or nothing was widened. Read it again, then choose.',
  invalid: 'That did not look right. Check your choices and try again.',
  not_found: 'Automatic sending is not on, so there is nothing to stop.',
  unavailable: 'This is not available right now. Try again in a minute.',
};

/** True when sending is on at the current wording: active, and the version the person accepted is current. */
export function isSendingOn(view: SendApprovalView): boolean {
  const a = view.approval;
  return a !== null && a.status === 'active' && a.textVersion >= view.version;
}

/** True when the person accepted older wording: the banner asks them to read the new text (D4). */
export function isTextOutdated(view: SendApprovalView): boolean {
  return view.approval !== null && view.approval.textVersion < view.version;
}

/** One line for the status area of every client. */
export function statusLine(view: SendApprovalView): string {
  if (isSendingOn(view)) return 'Automatic sending is on.';
  if (isTextOutdated(view)) return 'Automatic sending is paused until you read the new wording.';
  return 'Automatic sending is off. You review every application.';
}

/** The answer groups ticked by default in the text, for a first grant. */
export function defaultAnswerGroups(text: SendApprovalText): SendScope['answerGroups'] {
  return text.answerGroups.filter((g) => g.default).map((g) => g.key);
}

export interface ScopeFields {
  readonly profileIds: readonly string[];
  readonly dailyLimit: string;
  readonly minFit: string;
  readonly answerGroups: readonly string[];
  readonly excludedCompanyIds: readonly string[];
}

const WHOLE = /^[0-9]{1,3}$/;

/** A scope from form text, or undefined when it is not a valid scope. Numbers must be plain digits. */
export function parseScope(f: ScopeFields): SendScope | undefined {
  if (!WHOLE.test(f.dailyLimit) || !WHOLE.test(f.minFit)) return undefined;
  const parsed = SendScope.safeParse({
    profileIds: [...new Set(f.profileIds)],
    dailyLimit: Number(f.dailyLimit),
    minFit: Number(f.minFit),
    excludedCompanyIds: [...new Set(f.excludedCompanyIds)],
    answerGroups: [...new Set(f.answerGroups)],
  });
  return parsed.success ? parsed.data : undefined;
}

export type EditKind = 'grant' | 'narrow' | 'unchanged';

/**
 * Which call a scope edit needs. Turning sending on, or any widening, is a grant (with step-up); a
 * pure narrowing is a narrow (no step-up); the same scope again changes nothing. The server makes
 * the same comparison and refuses a mismatch, so this only picks the call.
 */
export function editKind(view: SendApprovalView, next: SendScope): EditKind {
  if (!isSendingOn(view) || view.approval === null) return 'grant';
  const { widened, narrowed } = compareScope(view.approval.scope, next);
  if (widened.length > 0) return 'grant';
  return narrowed.length > 0 ? 'narrow' : 'unchanged';
}

/** What a first grant starts from: the default daily limit, no minimum fit, the default answer groups. */
export function firstScopeDefaults(text: SendApprovalText): {
  dailyLimit: number;
  minFit: number;
  answerGroups: SendScope['answerGroups'];
} {
  return { dailyLimit: SEND_DAILY_DEFAULT, minFit: 0, answerGroups: defaultAnswerGroups(text) };
}

export const SEND_NOTICE_TEXT = {
  granted: 'Automatic sending is on, within the limits you set.',
  narrowed: 'Your limits are tighter now. They apply to the next application.',
  unchanged: 'Nothing changed.',
  withdrawn:
    'Automatic sending is off. Applications waiting to be sent are back in your review list.',
  review_first: 'Got it. You will see each application before it goes.',
} as const;
export type SendNotice = keyof typeof SEND_NOTICE_TEXT;

export function sendNotice(code: unknown): string | undefined {
  return typeof code === 'string' && Object.hasOwn(SEND_NOTICE_TEXT, code)
    ? SEND_NOTICE_TEXT[code as SendNotice]
    : undefined;
}
