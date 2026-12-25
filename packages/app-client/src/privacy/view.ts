/**
 * Wording and rules for Settings > Data (T-723, T-210), moved from apps/web/src/lib/privacy-view.ts
 * (T-905). Pure. What stays in web: the address notices and step-up resume names, and the host
 * policy that reads the process environment.
 */
import type { DeletionStatus, ExportStatus } from '@autopilot/contracts';
import type { FailureReason } from '../outcome.js';

export const DATA_FAILURE_TEXT: Readonly<Record<FailureReason, string>> = {
  signed_out: 'You have been signed out. Sign in again to continue.',
  step_up_required: 'Confirm it is you first, then try again.',
  enroll_factor: 'Set up an authenticator app first. It is needed to confirm changes to your data.',
  limit_reached:
    'You already have an export in progress, or asked for one in the last 24 hours. Try again later.',
  invalid: 'That did not look right. Try again.',
  not_found: 'That is no longer available.',
  unavailable: 'This is not available right now. Try again in a minute.',
};

export const EXPORT_STATUS_TEXT: Readonly<Record<ExportStatus['status'], string>> = {
  queued: 'Waiting to start',
  running: 'Being prepared',
  ready: 'Ready to download',
  failed: 'Failed. You can ask for a new one.',
  expired: 'Expired. You can ask for a new one.',
};

/** A new export can be requested unless one is waiting or being built. */
export const canRequestExport = (e: ExportStatus | null): boolean =>
  e === null || !(e.status === 'queued' || e.status === 'running');

export const canDownload = (e: ExportStatus | null): e is ExportStatus =>
  e !== null && e.status === 'ready';

/** Deletion is pending: scheduled but not yet running. The grace period can be used to cancel. */
export const isScheduled = (d: DeletionStatus): boolean => d.status === 'scheduled';

export function deletionSentence(d: DeletionStatus): string {
  switch (d.status) {
    case 'scheduled':
      return d.scheduledFor === null
        ? 'Your account is scheduled for deletion.'
        : `Your account will be deleted on ${new Date(d.scheduledFor).toUTCString()}. Until then you can cancel.`;
    case 'running':
      return 'Your account is being deleted now. It can no longer be cancelled.';
    case 'completed':
      return 'Your account has been deleted.';
    case 'failed':
      return 'Deleting your account hit a problem. Support has been notified and will finish it.';
    case 'cancelled':
      return 'The last deletion request was cancelled.';
    case 'none':
      return 'Your account is not scheduled for deletion.';
  }
}

/**
 * A download link the page may send the browser to: https only, and only the exports bucket's S3
 * host. `allowedHost` (EXPORTS_DOWNLOAD_HOST) pins the exact host; without it, any
 * `<bucket>.s3[.<region>].amazonaws.com` host is accepted.
 */
export function isExportDownloadUrl(raw: string, allowedHost?: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username !== '' || u.password !== '') return false;
    const host = u.hostname.toLowerCase();
    if (allowedHost !== undefined && allowedHost !== '') return host === allowedHost.toLowerCase();
    return /^[a-z0-9][a-z0-9.-]*\.s3(\.[a-z0-9-]+)?\.amazonaws\.com$/.test(host);
  } catch {
    return false;
  }
}

/** The word the visitor types to confirm deletion; the contract requires the same literal. */
export const DELETE_CONFIRM_WORD = 'DELETE';
export const isDeleteConfirmed = (typed: string): boolean => typed.trim() === DELETE_CONFIRM_WORD;
