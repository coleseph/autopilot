/**
 * `coach.practice` (T-602). Started from the `workflow.practice` outbox row the API writes when a
 * practice answer is accepted. Ids only; the outbox idempotency key is the workflow id, so a
 * re-delivered row never scores twice. A spoken answer is transcribed and its audio deleted first
 * (voice.ts); a typed one goes straight to scoring.
 */
import { DBOS } from '@dbos-inc/dbos-sdk';
import { z } from 'zod';
import { defineWorkflow, type WorkflowDefinition } from '../workflows/define.js';
import { startsWorkflow } from '../workflows/dispatcher.js';
import { step } from '../workflows/steps.js';
import { scorePracticeSession, type PracticeDeps, type PracticeOutcome } from './score.js';
import { runVoicePath, type VoiceDeps } from './voice.js';

export const PracticeInput = z.object({ sessionId: z.uuid(), userId: z.uuid() });
export type PracticeInput = z.infer<typeof PracticeInput>;

export interface PracticeWorkflowDeps extends PracticeDeps {
  /** Present only where the speech adapter, audio store and voice checks are wired. */
  readonly voice?: VoiceDeps;
}

export type PracticeRun = PracticeOutcome | { readonly kind: 'voice_failed' };

export function registerPractice(deps: PracticeWorkflowDeps) {
  return defineWorkflow('coach.practice', PracticeInput, async (input): Promise<PracticeRun> => {
    // Spoken answers: transcribe and delete the audio first. A typed answer is `skipped` there.
    if (deps.voice !== undefined) {
      const voice = await runVoicePath(
        deps.voice,
        { step, sleep: (ms) => DBOS.sleepms(ms) },
        input,
      );
      if (voice === 'failed') return { kind: 'voice_failed' };
    }
    return step('score', () => scorePracticeSession(deps, input));
  });
}

/** Outbox handler for `workflow.practice`. */
export const practiceHandler = (workflow: WorkflowDefinition<PracticeInput>) =>
  startsWorkflow('workflow.practice', workflow, (p) => ({
    sessionId: p.sessionId,
    userId: p.userId,
  }));
