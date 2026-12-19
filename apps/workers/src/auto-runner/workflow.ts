/**
 * `auto.attempt` (T-409). Started from the `workflow.submit` outbox row; ids only. The outbox
 * idempotency key is the workflow id, so a re-delivered row never launches a second runner.
 */
import { DBOS } from '@dbos-inc/dbos-sdk';
import { z } from 'zod';
import { defineWorkflow, type WorkflowDefinition } from '../workflows/define.js';
import { startsWorkflow } from '../workflows/dispatcher.js';
import { step } from '../workflows/steps.js';
import { runAutoAttempt, type AutoRunnerDeps, type AutoRunOutcome } from './attempt.js';

export const AutoAttemptInput = z.object({ userId: z.uuid(), applicationId: z.uuid() });
export type AutoAttemptInput = z.infer<typeof AutoAttemptInput>;

export function registerAutoAttempt(deps: AutoRunnerDeps) {
  return defineWorkflow('auto.attempt', AutoAttemptInput, (input): Promise<AutoRunOutcome> =>
    runAutoAttempt(
      deps,
      // The launch step handles its own failures; no blind retries of a started container.
      {
        step: (name, fn) => step(name, fn, name.startsWith('launch_') ? { retry: false } : {}),
        sleep: (ms) => DBOS.sleepms(ms),
      },
      input,
    ),
  );
}

/** Outbox handler for `workflow.submit`. */
export const autoAttemptHandler = (workflow: WorkflowDefinition<AutoAttemptInput>) =>
  startsWorkflow('workflow.submit', workflow, (p) => ({
    userId: p.userId,
    applicationId: p.applicationId,
  }));
