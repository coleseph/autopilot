export * from './deletion.js';
export * from './hooks.js';
export * from './workflow.js';
export * from './export.js';
export * from './reapply.js';
export * from './zip.js';
export * from './ledger.js';

import { startsWorkflow } from '../workflows/dispatcher.js';
import type { WorkflowDefinition } from '../workflows/define.js';
import type { DataExportInput } from './workflow.js';

/** Outbox handler for `workflow.export`: the outbox idempotency key is the workflow id. */
export const dataExportHandler = (workflow: WorkflowDefinition<DataExportInput>) =>
  startsWorkflow('workflow.export', workflow, (p) => ({ userId: p.userId, exportId: p.exportId }));
