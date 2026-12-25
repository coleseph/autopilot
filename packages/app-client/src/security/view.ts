/**
 * Wording and ordering for Settings > Security (T-723). Pure, so the page and its tests share it.
 */
import type { AuthMethod, DeviceSummary, SessionSummary } from '@autopilot/contracts';
import type { FailureReason } from '../outcome.js';

export const SECURITY_FAILURE_TEXT: Readonly<Record<FailureReason, string>> = {
  signed_out: 'You have been signed out. Sign in again to continue.',
  step_up_required: 'Confirm it is you first, then try again.',
  enroll_factor:
    'Set up an authenticator app first. It is needed to confirm sensitive changes, and you can do that from your sign-in provider.',
  limit_reached: 'Too many attempts. Wait a moment and try again.',
  invalid: 'That did not look right. Check it and try again.',
  not_found: 'That item is already gone.',
  unavailable: 'This is not available right now. Try again in a minute.',
};

export const SECURITY_NOTICES = {
  session_revoked: 'That session is signed out.',
  others_revoked: 'Every other session is signed out.',
  device_revoked: 'That device can no longer use your account.',
} as const;
export type SecurityNotice = keyof typeof SECURITY_NOTICES;

export const isSecurityNotice = (v: string | undefined): v is SecurityNotice =>
  v !== undefined && Object.hasOwn(SECURITY_NOTICES, v);

/** The current session first, then the most recently active. */
export function orderSessions(sessions: readonly SessionSummary[]): SessionSummary[] {
  return [...sessions].sort(
    (a, b) =>
      Number(b.current) - Number(a.current) ||
      b.lastActiveAt.localeCompare(a.lastActiveAt) ||
      a.id.localeCompare(b.id),
  );
}

/** Most recently used first. */
export function orderDevices(devices: readonly DeviceSummary[]): DeviceSummary[] {
  return [...devices].sort(
    (a, b) =>
      b.lastRefreshAt.localeCompare(a.lastRefreshAt) || a.pairingId.localeCompare(b.pairingId),
  );
}

/** True when there is another session to sign out. */
export const hasOtherSessions = (sessions: readonly SessionSummary[]): boolean =>
  sessions.some((s) => !s.current);

const METHOD_LABEL: Readonly<Record<AuthMethod, string>> = {
  passkey: 'Passkey',
  magic_auth: 'Email link',
  google: 'Google',
  other: 'Sign-in provider',
};
export const methodLabel = (m: AuthMethod): string => METHOD_LABEL[m];

/** The step-up actions a form can resume, so a stray `?stepup=` value never reaches the page. */
export const STEP_UP_ACTIONS = ['revoke_others'] as const;
export type StepUpAction = (typeof STEP_UP_ACTIONS)[number];
export const asStepUpAction = (v: string | undefined): StepUpAction | undefined =>
  STEP_UP_ACTIONS.find((a) => a === v);

/** What a paired device is, in words: a phone says its platform when its build sent one (T-931). */
export function deviceKindLabel(d: Pick<DeviceSummary, 'kind' | 'platform'>): string {
  if (d.kind === 'extension') return 'Browser extension';
  if (d.platform === 'ios') return 'iPhone';
  if (d.platform === 'android') return 'Android phone';
  return 'Phone';
}
