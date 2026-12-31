/**
 * Child process for the draft workflow crash test (workflow.crash.int.test.ts). With CRASH_AT set,
 * it stops forever right after that step's transaction commits (before DBOS checkpoints the step),
 * and the parent SIGKILLs it: `draft` after the draft save, `draft_ready` after that transition,
 * `prepare` between the prepared answers and the placement (T-956).
 * A second run without CRASH_AT recovers the workflow on launch.
 */
import { writeFileSync } from 'node:fs';
import { createDataAccess, type DataAccess } from '@autopilot/db';
import { initTracing } from '@autopilot/observability';
import { z } from 'zod';
import { configureEngine, launchEngine, shutdownEngine } from '../../workflows/engine.js';
import { registerDraftWorkflow } from '../workflow.js';

const env = z
  .object({
    DATABASE_URL: z.string(),
    APPLICATION_ID: z.uuid(),
    USER_ID: z.uuid(),
    FACT_ID: z.uuid(),
    WORKFLOW_ID: z.string(),
    SIGNAL_FILE: z.string(),
    START: z.enum(['0', '1']),
    CRASH_AT: z.enum(['', 'draft', 'draft_ready', 'prepare']),
  })
  .parse(process.env);

const hang = (): Promise<never> => {
  writeFileSync(env.SIGNAL_FILE, 'committed');
  return new Promise(() => undefined); // committed, never checkpointed
};

// Every process has real spans before workflow code runs (T-805), as the worker's main does.
initTracing({ service: 'workers', version: 'test' });
const inner = createDataAccess({ connectionString: env.DATABASE_URL, max: 2 });
let userTxs = 0;
const data: DataAccess = {
  withUserTx: async (u, fn) => {
    const out = await inner.withUserTx(u, fn);
    // draftApplication: the first user transaction loads the target, the second saves the draft.
    userTxs += 1;
    if (env.CRASH_AT === 'draft' && userTxs === 2) await hang();
    return out;
  },
  withSystemTxIfAny: (req, fn, count) => inner.withSystemTxIfAny(req, fn, count),
  withGlobalReadTx: (fn) => inner.withGlobalReadTx(fn),
  withSystemTx: async (req, fn) => {
    // T-956 (W3 on #905): the answers are prepared and the placement has not begun. The
    // application is `drafted` with nothing queued for it; only the recovered run places it.
    if (env.CRASH_AT === 'prepare' && req.reason === 'draft place') await hang();
    const out = await inner.withSystemTx(req, fn);
    if (env.CRASH_AT === 'draft_ready' && req.reason.endsWith(' draft_ready')) await hang();
    return out;
  },
  close: () => inner.close(),
};

const doc = {
  summary: null,
  sections: [
    {
      roleId: 'r1',
      header: {
        title: 'Engineer',
        employer: 'Acme',
        startDate: null,
        endDate: null,
        isCurrent: true,
      },
      bullets: [{ text: 'Shipped the thing.', factIds: [env.FACT_ID] }],
    },
  ],
  skills: [],
};
configureEngine({ systemDatabaseUrl: env.DATABASE_URL, logLevel: 'error' });
const workflow = registerDraftWorkflow({
  data,
  gateway: {} as never,
  matcher: { match: () => Promise.resolve({ kind: 'unknown' }) },
  routeOpen: () => Promise.resolve(false),
  tailor: () =>
    Promise.resolve({
      kind: 'ok',
      doc,
      report: { issues: [] } as never,
      factIds: [env.FACT_ID],
      dropped: 0,
      fallbackRoles: 0,
      promptVersion: 'tailor-1',
      costUsdMicros: 1,
    }),
  cover: () => Promise.resolve({ kind: 'needs_you', reason: 'compose_failed' }),
});

await launchEngine();
if (env.START === '1') {
  await workflow.start(
    { applicationId: env.APPLICATION_ID, userId: env.USER_ID },
    { workflowId: env.WORKFLOW_ID },
  );
}
const { DBOS } = await import('@dbos-inc/dbos-sdk');
const result = await DBOS.retrieveWorkflow(env.WORKFLOW_ID).getResult();
process.stdout.write(`RESULT ${JSON.stringify(result)}\n`);
await shutdownEngine();
await inner.close();
