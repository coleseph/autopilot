/**
 * Calls for Settings > Data (T-723, T-210), moved from apps/web/src/lib/privacy-api.ts (T-905):
 * export your data, download it, and delete your account with the 7-day grace period. Every
 * mutation needs a fresh step-up, which the API enforces; a grant rides in the caller's `Call`.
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
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';

export type { DeletionStatus, ExportStatus };

export interface DataPageData {
  readonly deletion: DeletionStatus;
  /** The latest export, or null when none was requested. */
  readonly export: ExportStatus | null;
}

export function loadData(call: Call): Promise<Outcome<DataPageData>> {
  return call(async (opts) => {
    const [deletion, latest] = await Promise.all([
      callRoute(privacyDeletionStatus, undefined, opts),
      callRoute(privacyExportStatus, undefined, opts),
    ]);
    return { deletion, export: latest.export };
  });
}

export function requestExport(call: Call): Promise<Outcome<ExportStatus>> {
  return call((opts) => callRoute(privacyExportRequest, undefined, opts));
}

/** A 10-minute link to a ready export. */
export function downloadExport(call: Call, exportId: string): Promise<Outcome<string>> {
  return call(
    async (opts) => (await callRoute(privacyExportDownload, { params: { exportId } }, opts)).url,
  );
}

export function requestDeletion(call: Call): Promise<Outcome<DeletionStatus>> {
  return call((opts) => callRoute(privacyDeletionRequest, { body: { confirm: 'DELETE' } }, opts));
}

export function cancelDeletion(call: Call): Promise<Outcome<DeletionStatus>> {
  return call((opts) => callRoute(privacyDeletionCancel, undefined, opts));
}
