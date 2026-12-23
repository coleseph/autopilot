/**
 * Wording and rules for Settings > Data (T-723, T-210). Pure, so the page and its tests share it.
 */
import type { DeletionStatus, ExportStatus } from '@autopilot/contracts';
import type { FailureReason } from './support-api.js';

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

export const DATA_NOTICES = {
  export_requested: 'We are preparing your export. This page shows when it is ready.',
  deletion_scheduled: 'Your account is scheduled for deletion.',
  deletion_cancelled: 'Deletion cancelled. Your account stays.',
} as const;
export type DataNotice = keyof typeof DATA_NOTICES;
export const isDataNotice = (v: string | undefined): v is DataNotice =>
  v !== undefined && Object.hasOwn(DATA_NOTICES, v);

/** The actions that need a step-up and can be resumed from the address. */
export const DATA_STEP_UP_ACTIONS = ['export', 'download', 'delete', 'cancel_delete'] as const;
export type DataStepUpAction = (typeof DATA_STEP_UP_ACTIONS)[number];
export const asDataStepUp = (v: string | undefined): DataStepUpAction | undefined =>
  DATA_STEP_UP_ACTIONS.find((a) => a === v);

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

export type ExportDownloadHosts =
  | { readonly kind: 'pinned'; readonly host: string }
  | { readonly kind: 'any_s3' }
  | { readonly kind: 'none' };

const DEPLOYED_ENVS: ReadonlySet<string> = new Set(['dev', 'staging', 'prod']);

/**
 * Which hosts an export download link may send the browser to (ASVS V3.7.2). EXPORTS_DOWNLOAD_HOST
 * pins one host. The `*.s3*.amazonaws.com` wildcard is only for AUTOPILOT_ENV test or local; in any
 * other environment, including an unset or unknown one, a missing host refuses every link.
 */
export function exportDownloadHosts(
  env: Readonly<Record<string, string | undefined>>,
): ExportDownloadHosts {
  const host = env.EXPORTS_DOWNLOAD_HOST;
  if (host !== undefined && host !== '') return { kind: 'pinned', host };
  if (env.AUTOPILOT_ENV === 'test' || env.AUTOPILOT_ENV === 'local') return { kind: 'any_s3' };
  return { kind: 'none' };
}

/** A deployed web process (dev, staging, prod) refuses to start without the pinned host. */
export function exportHostBootProblem(
  env: Readonly<Record<string, string | undefined>>,
): string | null {
  if (!DEPLOYED_ENVS.has(env.AUTOPILOT_ENV ?? '')) return null;
  return exportDownloadHosts(env).kind === 'pinned'
    ? null
    : `EXPORTS_DOWNLOAD_HOST is required when AUTOPILOT_ENV=${env.AUTOPILOT_ENV ?? ''}`;
}

/** True when `raw` is a download link the current environment allows. */
export function exportDownloadAllowed(
  raw: string,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  const hosts = exportDownloadHosts(env);
  if (hosts.kind === 'none') return false;
  return isExportDownloadUrl(raw, hosts.kind === 'pinned' ? hosts.host : undefined);
}

/** The word the visitor types to confirm deletion; the contract requires the same literal. */
export const DELETE_CONFIRM_WORD = 'DELETE';
export const isDeleteConfirmed = (typed: string): boolean => typed.trim() === DELETE_CONFIRM_WORD;
