/**
 * Wording and rules for Settings > Data (T-723, T-210). The shared ones live in
 * `@autopilot/app-client/privacy`; what stays here is web-only: the address notices and step-up
 * names, and the download-host policy that reads the process environment (ASVS V3.7.2).
 */
import { isExportDownloadUrl } from '@autopilot/app-client/privacy';

export * from '@autopilot/app-client/privacy';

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
