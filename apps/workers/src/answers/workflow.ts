/**
 * `application.prepare_answers` (T-408 part 3a-2). Started from the `workflow.prepare_answers`
 * outbox row that the state machine writes when an application enters `awaiting_review` or
 * `manual_prep`, and from the user's "prepare again" request. The outbox idempotency key is the
 * workflow id, so a re-delivered row never runs twice. The step's checkpoint holds counts only.
 *
 * T-956 part 4: the same row is written when the person answers what the draft step asked, and
 * for the day after a drafted application waited for the daily limit. The application is then
 * still `drafted`, so after preparing, the `place` step places it (draft/place.ts); in any other
 * state that step writes nothing.
 */
import { currentOrigin } from '@autopilot/observability';
import { z } from 'zod';
import { defineWorkflow, type WorkflowDefinition } from '../workflows/define.js';
import { startsWorkflow } from '../workflows/dispatcher.js';
import { step } from '../workflows/steps.js';
import { placeDrafted, type PlaceDeps } from '../draft/place.js';
import { prepareApplicationAnswers, type PrepareFlowDeps, type PrepareOutcome } from './flow.js';

export const PrepareAnswersInput = z.object({ applicationId: z.uuid(), userId: z.uuid() });
export type PrepareAnswersInput = z.infer<typeof PrepareAnswersInput>;

export function registerPrepareAnswers(deps: PrepareFlowDeps & PlaceDeps) {
  return defineWorkflow(
    'application.prepare_answers',
    PrepareAnswersInput,
    async (input): Promise<PrepareOutcome> => {
      const prepared = await step('prepare', () =>
        prepareApplicationAnswers(deps, { ...input, trace: currentOrigin() }),
      );
      await step('place', () => placeDrafted(deps, { ...input, trace: currentOrigin() }));
      return prepared;
    },
  );
}

/** Outbox handler for `workflow.prepare_answers`. */
export const prepareAnswersHandler = (workflow: WorkflowDefinition<PrepareAnswersInput>) =>
  startsWorkflow('workflow.prepare_answers', workflow, (p) => ({
    applicationId: p.applicationId,
    userId: p.userId,
  }));
