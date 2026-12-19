import { startsWorkflow } from '../workflows/dispatcher.js';
import type { WorkflowDefinition } from '../workflows/define.js';
import type { ResumeImportInput } from './workflow.js';

export {
  MAX_TEXT,
  MIN_TEXT,
  registerResumeImport,
  ResumeImportInput,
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
