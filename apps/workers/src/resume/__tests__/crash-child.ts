/**
 * Child process for the resume import crash test (workflow.crash.int.test.ts). With CRASH=1 it
 * stops forever right after the `parse_merge` transaction commits (before DBOS checkpoints the
 * step), and the parent SIGKILLs it. A second run without CRASH recovers the workflow on launch.
 */
import { writeFileSync } from 'node:fs';
import { createDataAccess, type DataAccess } from '@autopilot/db';
import { initTracing } from '@autopilot/observability';
import { buildCase } from '@autopilot/evals';
import { z } from 'zod';
import { configureEngine, launchEngine, shutdownEngine } from '../../workflows/engine.js';
import { registerResumeImport } from '../workflow.js';
import { harness } from './harness.js';

const env = z
  .object({
    DATABASE_URL: z.string(),
    IMPORT_ID: z.uuid(),
    USER_ID: z.uuid(),
    WORKFLOW_ID: z.string(),
    SIGNAL_FILE: z.string(),
    START: z.enum(['0', '1']),
    CRASH: z.enum(['0', '1']),
  })
  .parse(process.env);

// Every process has real spans before workflow code runs (T-805), as the worker's main does.
initTracing({ service: 'workers', version: 'test' });
const inner = createDataAccess({ connectionString: env.DATABASE_URL, max: 2 });
const data: DataAccess = {
  withUserTx: (u, fn) => inner.withUserTx(u, fn),
  withSystemTxIfAny: (req, fn, count) => inner.withSystemTxIfAny(req, fn, count),
  withGlobalReadTx: (fn) => inner.withGlobalReadTx(fn),
  withSystemTx: async (req, fn) => {
    const out = await inner.withSystemTx(req, fn);
    if (env.CRASH === '1' && req.reason.endsWith('resume_import.parse_merge')) {
      writeFileSync(env.SIGNAL_FILE, 'committed');
      await new Promise(() => undefined); // committed, never checkpointed
    }
    return out;
  },
  close: () => inner.close(),
};
configureEngine({ systemDatabaseUrl: env.DATABASE_URL, logLevel: 'error' });
const workflow = registerResumeImport(harness(data, buildCase(3)).deps);

await launchEngine();
if (env.START === '1') {
  await workflow.start(
    { importId: env.IMPORT_ID, userId: env.USER_ID },
    { workflowId: env.WORKFLOW_ID },
  );
}
const { DBOS } = await import('@dbos-inc/dbos-sdk');
const result = await DBOS.retrieveWorkflow(env.WORKFLOW_ID).getResult();
process.stdout.write(`RESULT ${JSON.stringify(result)}\n`);
await shutdownEngine();
await inner.close();
