export * from './deletion.js';
export * from './hooks.js';
export * from './workflow.js';
export * from './export.js';
export * from './export-store.js';
export * from './reapply.js';
export * from './zip.js';
export * from './ledger.js';

import { startsWorkflow, type OutboxHandlers } from '../workflows/dispatcher.js';
import type { WorkflowDefinition } from '../workflows/define.js';
import type { DataExportInput, ExportDownloadCleanupInput } from './workflow.js';

/** Outbox handler for `workflow.export`: the outbox idempotency key is the workflow id. */
export const dataExportHandler = (workflow: WorkflowDefinition<DataExportInput>) =>
  startsWorkflow('workflow.export', workflow, (p) => ({ userId: p.userId, exportId: p.exportId }));

/** Outbox handler for `workflow.export_download_cleanup`; one workflow per staged copy. */
export const exportDownloadCleanupHandler = (
  workflow: WorkflowDefinition<ExportDownloadCleanupInput>,
) =>
  startsWorkflow('workflow.export_download_cleanup', workflow, (p) => ({
    userId: p.userId,
    exportId: p.exportId,
    nonce: p.nonce,
    deleteAfterMs: p.deleteAfterMs,
  }));

/**
 * Outbox handlers for the export workflows (T-210). `notify.export_ready` is served by
 * `notifyHandlers`. Wire both into `drainOutboxOnce` in the worker entrypoint.
 */
export function privacyExportHandlers(workflows: {
  readonly export: WorkflowDefinition<DataExportInput>;
  readonly downloadCleanup: WorkflowDefinition<ExportDownloadCleanupInput>;
}): OutboxHandlers {
  return {
    'workflow.export': dataExportHandler(workflows.export),
    'workflow.export_download_cleanup': exportDownloadCleanupHandler(workflows.downloadCleanup),
  };
}
