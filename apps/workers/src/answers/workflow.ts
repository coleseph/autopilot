/**
 * `application.prepare_answers` (T-408 part 3a-2). Started from the `workflow.prepare_answers`
 * outbox row that the state machine writes when an application enters `awaiting_review` or
 * `manual_prep`, and from the user's "prepare again" request. The outbox idempotency key is the
 * workflow id, so a re-delivered row never runs twice. The step's checkpoint holds counts only.
 */
import { currentTraceId } from '@autopilot/observability';
import { z } from 'zod';
import { defineWorkflow, type WorkflowDefinition } from '../workflows/define.js';
import { startsWorkflow } from '../workflows/dispatcher.js';
import { step } from '../workflows/steps.js';
import { prepareApplicationAnswers, type PrepareFlowDeps, type PrepareOutcome } from './flow.js';

export const PrepareAnswersInput = z.object({ applicationId: z.uuid(), userId: z.uuid() });
export type PrepareAnswersInput = z.infer<typeof PrepareAnswersInput>;

export function registerPrepareAnswers(deps: PrepareFlowDeps) {
  return defineWorkflow(
    'application.prepare_answers',
    PrepareAnswersInput,
    (input): Promise<PrepareOutcome> =>
      step('prepare', () =>
        prepareApplicationAnswers(deps, { ...input, traceId: currentTraceId() ?? 'workflow' }),
      ),
  );
}

/** Outbox handler for `workflow.prepare_answers`. */
export const prepareAnswersHandler = (workflow: WorkflowDefinition<PrepareAnswersInput>) =>
  startsWorkflow('workflow.prepare_answers', workflow, (p) => ({
    applicationId: p.applicationId,
    userId: p.userId,
  }));
