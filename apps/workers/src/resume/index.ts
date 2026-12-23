import { startsWorkflow } from '../workflows/dispatcher.js';
import type { WorkflowDefinition } from '../workflows/define.js';
import type { ResumeImportInput, ResumeImportPurgeInput } from './workflow.js';

export {
  MAX_TEXT,
  MIN_TEXT,
  registerResumeImport,
  registerResumeImportPurge,
  ResumeImportInput,
  ResumeImportPurgeInput,
  type ResumeImportDeps,
  type ResumeImportOutcome,
} from './workflow.js';
export { runLocalSandbox } from './sandbox/run-local.js';

/** Outbox handler for `workflow.resume_import`: the outbox idempotency key is the workflow id. */
export const resumeImportHandler = (workflow: WorkflowDefinition<ResumeImportInput>) =>
  startsWorkflow('workflow.resume_import', workflow, (p) => ({
    importId: p.importId,
    userId: p.userId,
  }));

/** Outbox handler for `workflow.resume_import_purge`: one sleeping workflow per staged text. */
export const resumeImportPurgeHandler = (workflow: WorkflowDefinition<ResumeImportPurgeInput>) =>
  startsWorkflow('workflow.resume_import_purge', workflow, (p) => ({
    importId: p.importId,
    userId: p.userId,
    purgeAfterMs: p.purgeAfterMs,
  }));
