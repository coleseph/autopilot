/**
 * Child process for the crash-resume test (workflows.int.test.ts). Runs one
 * workflow: start_draft (transition) -> external effect (outbox row with an
 * idempotency key) -> draft_ready (transition). With CRASH=1 it stops forever
 * inside the effect step, after the effect committed but before DBOS
 * checkpoints the step, and the parent SIGKILLs it. A second run without
 * CRASH recovers the workflow on launch.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { writeFileSync } from 'node:fs';
import { createDataAccess, enqueueOutbox } from '@autopilot/db';
import { initTracing } from '@autopilot/observability';
import { DBOS } from '@dbos-inc/dbos-sdk';
import { z } from 'zod';
import { defineWorkflow } from '../define.js';
import { configureEngine, launchEngine, shutdownEngine } from '../engine.js';
import { effectKey, step, transitionStep } from '../steps.js';

import { currentOrigin } from '@autopilot/observability';
const env = z
  .object({
    DATABASE_URL: z.string(),
    APP_ID: z.uuid(),
    USER_ID: z.uuid(),
    WORKFLOW_ID: z.string(),
    SIGNAL_FILE: z.string(),
    START: z.enum(['0', '1']),
    CRASH: z.enum(['0', '1']),
  })
  .parse(process.env);

// Every process has real spans before workflow code runs (T-805), as the worker's main does.
initTracing({ service: 'workers', version: 'test' });
const data = createDataAccess({ connectionString: env.DATABASE_URL, max: 2 });
configureEngine({ systemDatabaseUrl: env.DATABASE_URL, logLevel: 'error' });

const Input = z.object({ applicationId: z.uuid(), userId: z.uuid() });
const workflow = defineWorkflow('test.crash_resume', Input, async (input) => {
  await transitionStep(data, 'start_draft', {
    ...input,
    event: 'start_draft',
    worker: 'crash_test',
  });
  await step(
    'external_effect',
    async () => {
      const key = effectKey('effect');
      await data.withSystemTx(
        {
          scope: 'workflow_step',
          userId: input.userId,
          reason: 'crash test effect',
          trace: currentOrigin(),
        },
        (tx) =>
          enqueueOutbox(tx, {
            trace: testTraceOrigin(),
            userId: input.userId,
            topic: 'notify.status_change',
            payload: {
              applicationId: input.applicationId,
              userId: input.userId,
              toState: 'drafting',
            },
            idempotencyKey: key,
          }),
      );
      if (env.CRASH === '1') {
        writeFileSync(env.SIGNAL_FILE, 'effect-committed');
        await new Promise<never>(() => undefined); // the parent kills us here
      }
    },
    { retry: false },
  );
  await transitionStep(data, 'draft_ready', {
    ...input,
    event: 'draft_ready',
    worker: 'crash_test',
  });
  return 'done';
});

await launchEngine();
const result =
  env.START === '1'
    ? await workflow.run(
        { applicationId: env.APP_ID, userId: env.USER_ID },
        { workflowId: env.WORKFLOW_ID },
      )
    : await DBOS.retrieveWorkflow(env.WORKFLOW_ID).getResult();
process.stdout.write(`RESULT ${String(result)}\n`);
await shutdownEngine();
await data.close();
