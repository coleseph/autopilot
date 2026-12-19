import { startsWorkflow } from '../workflows/dispatcher.js';
import type { WorkflowDefinition } from '../workflows/define.js';
import type { MatchProfileInput } from './workflow.js';

export {
  MatchProfileInput,
  profileQueryText,
  registerMatchProfile,
  TITLE_RECALL,
  VECTOR_RECALL,
  type MatchDeps,
  type MatchProfileOutcome,
} from './workflow.js';

/** Outbox handler for `workflow.match_profile`: the outbox idempotency key is the workflow id. */
export const matchProfileHandler = (workflow: WorkflowDefinition<MatchProfileInput>) =>
  startsWorkflow('workflow.match_profile', workflow, (p) => ({
    userId: p.userId,
    profileId: p.profileId,
  }));
