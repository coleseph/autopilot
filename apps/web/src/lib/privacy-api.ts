/**
 * Server-side calls for Settings > Data (T-723, T-210): export your data, download it, and delete
 * your account with the 7-day grace period. Every mutation needs a fresh step-up, which the API
 * enforces; the page only asks for it and resumes the action.
 */
import {
  callRoute,
  privacyDeletionCancel,
  privacyDeletionRequest,
  privacyDeletionStatus,
  privacyExportDownload,
  privacyExportRequest,
  privacyExportStatus,
  type DeletionStatus,
  type ExportStatus,
} from '@autopilot/contracts';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type { DeletionStatus, ExportStatus };

export interface DataPageData {
  readonly deletion: DeletionStatus;
  /** The latest export, or null when none was requested. */
  readonly export: ExportStatus | null;
}

export function loadData(deps: SupportApiDeps): Promise<Outcome<DataPageData>> {
  return call(deps, async (opts) => {
    const [deletion, latest] = await Promise.all([
      callRoute(privacyDeletionStatus, undefined, opts),
      callRoute(privacyExportStatus, undefined, opts),
    ]);
    return { deletion, export: latest.export };
  });
}

export function requestExport(deps: SupportApiDeps, stepUp = ''): Promise<Outcome<ExportStatus>> {
  return call(deps, (opts) => callRoute(privacyExportRequest, undefined, opts), stepUp);
}

/** A 10-minute link to a ready export. */
export function downloadExport(
  deps: SupportApiDeps,
  exportId: string,
  stepUp = '',
): Promise<Outcome<string>> {
  return call(
    deps,
    async (opts) => (await callRoute(privacyExportDownload, { params: { exportId } }, opts)).url,
    stepUp,
  );
}

export function requestDeletion(
  deps: SupportApiDeps,
  stepUp = '',
): Promise<Outcome<DeletionStatus>> {
  return call(
    deps,
    (opts) => callRoute(privacyDeletionRequest, { body: { confirm: 'DELETE' } }, opts),
    stepUp,
  );
}

export function cancelDeletion(
  deps: SupportApiDeps,
  stepUp = '',
): Promise<Outcome<DeletionStatus>> {
  return call(deps, (opts) => callRoute(privacyDeletionCancel, undefined, opts), stepUp);
}
