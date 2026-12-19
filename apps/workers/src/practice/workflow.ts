/**
 * `coach.practice` (T-602). Started from the `workflow.practice` outbox row the API writes when a
 * practice answer is accepted. Ids only; the outbox idempotency key is the workflow id, so a
 * re-delivered row never scores twice. Text mode today; the voice steps (transcribe, delete audio)
 * join in part 3.
 */
import { z } from 'zod';
import { defineWorkflow, type WorkflowDefinition } from '../workflows/define.js';
import { startsWorkflow } from '../workflows/dispatcher.js';
import { step } from '../workflows/steps.js';
import { scorePracticeSession, type PracticeDeps, type PracticeOutcome } from './score.js';

export const PracticeInput = z.object({ sessionId: z.uuid(), userId: z.uuid() });
export type PracticeInput = z.infer<typeof PracticeInput>;

export function registerPractice(deps: PracticeDeps) {
  return defineWorkflow('coach.practice', PracticeInput, (input): Promise<PracticeOutcome> =>
    step('score', () => scorePracticeSession(deps, input)),
  );
}

/** Outbox handler for `workflow.practice`. */
export const practiceHandler = (workflow: WorkflowDefinition<PracticeInput>) =>
  startsWorkflow('workflow.practice', workflow, (p) => ({
    sessionId: p.sessionId,
    userId: p.userId,
  }));
