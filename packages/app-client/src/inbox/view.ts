/**
 * Wording and checks for the Inbox screen (T-723), moved from apps/web/src/lib/inbox-view.ts (T-905). Pure,
 * so the web page, the phone screen and their tests share them.
 */
import type { GmailStatus } from '@autopilot/contracts';
import type { FailureReason } from '../outcome.js';

export type GmailModeValue = 'dry_run' | 'active';

export interface GmailActivity {
  readonly id: string;
  readonly senderDomain: string | null;
  readonly category: string | null;
  readonly actionTaken: string | null;
  readonly dryRun: boolean;
  readonly createdAt: string;
  readonly undoneAt: string | null;
  readonly undoExpiresAt: string | null;
}

export const INBOX_FAILURE_TEXT: Readonly<Record<FailureReason, string>> = {
  signed_out: 'You have been signed out. Sign in again to continue.',
  step_up_required: 'Confirm it is you first, then try again.',
  enroll_factor: 'Set up an authenticator app first.',
  limit_reached: 'Too many attempts. Wait a minute and try again.',
  invalid: 'That did not look right. Try again.',
  not_found: 'That item is no longer available.',
  unavailable: 'Gmail is not available right now. Try again in a minute.',
};

export const INBOX_NOTICES = {
  connected:
    'Gmail is connected. Autopilot starts in preview mode: it only shows what it would do.',
  mode_saved: 'Mode saved.',
  undone: 'Undo queued. The message goes back where it was.',
  undone_application:
    'Undone. The application is back to its earlier status, and the message goes back where it was.',
  undone_kept:
    'The message goes back where it was. The application has changed since this email, so its status stays as it is; change it from its page if you need to.',
  disconnecting: 'Disconnecting. Access is being revoked and your sorting history deleted.',
  declined: 'Gmail was not connected. You can try again any time.',
} as const;
export type InboxNotice = keyof typeof INBOX_NOTICES;

export const isInboxNotice = (v: string | undefined): v is InboxNotice =>
  v !== undefined && Object.hasOwn(INBOX_NOTICES, v);

export const MODE_LABEL: Readonly<Record<GmailModeValue, string>> = {
  dry_run: 'Preview only: show what would be sorted, change nothing',
  active: 'Active: label job-search mail and archive confirmed rejections and receipts',
};

export const asMode = (v: string): GmailModeValue | undefined =>
  v === 'dry_run' || v === 'active' ? v : undefined;

const STATUS_TEXT: Readonly<Record<GmailStatus['status'], string>> = {
  not_connected: 'Not connected',
  active: 'Connected',
  revoked: 'Access was revoked in Google. Connect again to resume.',
  disconnecting: 'Disconnecting',
  error: 'Connected, but something is wrong. Disconnect and connect again.',
};
export const statusText = (s: GmailStatus): string => STATUS_TEXT[s.status];

/** Connect is offered unless Gmail is off (T-1018) or a connection is working or being torn down. */
export const canConnect = (s: GmailStatus): boolean =>
  s.offered && (s.status === 'not_connected' || s.status === 'revoked' || s.status === 'error');
export const canDisconnect = (s: GmailStatus): boolean =>
  s.status === 'active' || s.status === 'error' || s.status === 'revoked';

const words = (v: string): string => v.replaceAll('_', ' ');

/** One line for an activity row: what happened, in plain words. No subject or body exists to show. */
export function activitySentence(a: GmailActivity): string {
  const from = a.senderDomain ?? 'an unknown sender';
  const cat = a.category === null ? 'job-search mail' : words(a.category);
  const act =
    a.actionTaken === null || a.actionTaken === 'none' ? 'no action' : words(a.actionTaken);
  return a.dryRun
    ? `Would have sorted ${cat} from ${from}: ${act} (preview)`
    : `Sorted ${cat} from ${from}: ${act}`;
}

/** Undo is offered for a live (not preview) action that is not undone and still inside its window. */
export function canUndo(a: GmailActivity, now: Date): boolean {
  if (a.dryRun || a.undoneAt !== null || a.undoExpiresAt === null) return false;
  return new Date(a.undoExpiresAt).getTime() > now.getTime();
}

/** Where the browser may be sent to consent: Google's own account host over https, nothing else. */
export function isGoogleConsentUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && u.hostname === 'accounts.google.com' && u.username === '';
  } catch {
    return false;
  }
}
