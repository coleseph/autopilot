/**
 * `coach.prep_pack` (T-601 design §2). Started from the `workflow.prep_pack` outbox row written
 * when an interview item with an application is created, or when the user asks to regenerate. The
 * outbox idempotency key is the workflow id, so a re-delivered row never builds twice. The step's
 * checkpoint holds counts and enums only, never fact, story or brief text. Runs on the general
 * workers role: nothing here needs a user data key (ADR-0026).
 */
import { PrepStageSchema } from '@autopilot/contracts';
import { z } from 'zod';
import { defineWorkflow, type WorkflowDefinition } from '../workflows/define.js';
import { startsWorkflow } from '../workflows/dispatcher.js';
import { step } from '../workflows/steps.js';
import {
  buildIntroRequest,
  closeFailedIntroRequest,
  type IntroDeps,
  type IntroRequestOutcome,
} from './intro.js';
import { buildPrepPack, type PrepPackDeps, type PrepPackOutcome } from './prep.js';

export const PrepPackInput = z.object({
  userId: z.uuid(),
  applicationId: z.uuid(),
  interviewItemId: z.uuid(),
  stage: PrepStageSchema,
});
export type PrepPackInput = z.infer<typeof PrepPackInput>;

export function registerPrepPack(deps: PrepPackDeps) {
  return defineWorkflow('coach.prep_pack', PrepPackInput, (input): Promise<PrepPackOutcome> =>
    step('build', () => buildPrepPack(deps, input)),
  );
}

/** Outbox handler for `workflow.prep_pack`. */
export const prepPackHandler = (workflow: WorkflowDefinition<PrepPackInput>) =>
  startsWorkflow('workflow.prep_pack', workflow, (p) => ({
    userId: p.userId,
    applicationId: p.applicationId,
    interviewItemId: p.interviewItemId,
    stage: p.stage,
  }));

export const IntroAnswerInput = z.object({ userId: z.uuid(), requestId: z.uuid() });
export type IntroAnswerInput = z.infer<typeof IntroAnswerInput>;

/** `coach.intro_answer` (T-846): the checkpoint holds the outcome enum only, never a word of the answer. */
export function registerIntroAnswer(deps: IntroDeps) {
  return defineWorkflow(
    'coach.intro_answer',
    IntroAnswerInput,
    async (input): Promise<IntroRequestOutcome | 'failed'> => {
      try {
        return await step('build', () => buildIntroRequest(deps, input));
      } catch (err) {
        // The step's own retries are spent: close the request (its words are cleared) and let the
        // failure reach the dead-letter alarm as before.
        await step('close_failed', () => closeFailedIntroRequest(deps, input));
        throw err;
      }
    },
  );
}

/** Outbox handler for `workflow.intro_answer`. */
export const introAnswerHandler = (workflow: WorkflowDefinition<IntroAnswerInput>) =>
  startsWorkflow('workflow.intro_answer', workflow, (p) => ({
    userId: p.userId,
    requestId: p.requestId,
  }));
