/**
 * `defineWorkflow`: the only way to register a durable workflow (T-107).
 * - Input is parsed with a Zod schema of ids and enums (T-005 S1, TM-DB-06).
 * - The caller's trace carrier rides in the input, so every step joins the
 *   trace that caused it (T-105 design section 3.3).
 * - Workflow ids are idempotency keys: starting the same id twice runs once.
 */
import { DBOS } from '@dbos-inc/dbos-sdk';
import { TraceCarrierPayloadSchema } from '@autopilot/contracts';
import { injectCarrier, withWorkflowTrace, type TraceCarrier } from '@autopilot/observability';
import { z } from 'zod';
import { workflowRuns } from '../runtime/metrics.js';

export const WORKFLOW_NAME = /^[a-z][a-z0-9_.]{2,60}$/;

/**
 * The worker role this process registers workflows for (ADR-0026). Set once at boot by
 * `startWorker`; after that, defining a workflow the role may not run throws before DBOS sees it,
 * so a general worker can never register (or recover) an account deletion or export.
 */
let registrationGuard: ((name: string) => boolean) | null = null;

export class WorkflowNotAllowedError extends Error {
  constructor(name: string) {
    super(`workflow ${name} is not allowed for this worker role`);
    this.name = 'WorkflowNotAllowedError';
  }
}

/** Restricts every later `defineWorkflow` to names `allowed` accepts. Null lifts it (tests only). */
export function restrictWorkflowRegistration(allowed: ((name: string) => boolean) | null): void {
  registrationGuard = allowed;
}

export interface WorkflowDefinition<I> {
  readonly name: string;
  /** Start (or join, if the id already exists) a workflow run. Returns the workflow id. */
  start(input: I, options: { workflowId: string }): Promise<string>;
  /** Run to completion and return its result (tests, synchronous callers). */
  run(input: I, options: { workflowId: string }): Promise<unknown>;
}

type Envelope<I> = { input: I; trace?: TraceCarrier | undefined };

export function defineWorkflow<S extends z.ZodObject>(
  name: string,
  schema: S,
  body: (input: z.infer<S>) => Promise<unknown>,
): WorkflowDefinition<z.infer<S>> {
  if (!WORKFLOW_NAME.test(name)) throw new Error(`invalid workflow name ${name}`);
  if (registrationGuard === null) {
    // Fail closed in production: a module that defines a workflow before startWorker set the
    // role's guard (for example at import time) must stop the boot, not register unguarded.
    if (process.env['NODE_ENV'] === 'production') throw new WorkflowNotAllowedError(name);
  } else if (!registrationGuard(name)) throw new WorkflowNotAllowedError(name);
  const envelopeSchema = z
    .object({ input: schema.strict(), trace: TraceCarrierPayloadSchema.optional() })
    .strict();

  const registered = DBOS.registerWorkflow(
    async (envelope: Envelope<z.infer<S>>) => {
      const parsed = envelopeSchema.parse(envelope) as Envelope<z.infer<S>>;
      return withWorkflowTrace(parsed.trace, `workflow ${name}`, DBOS.workflowID ?? name, () =>
        countedRun(name, () => body(parsed.input)),
      );
    },
    { name },
  );

  const envelopeFor = (input: z.infer<S>): Envelope<z.infer<S>> => {
    const trace = injectCarrier();
    return envelopeSchema.parse({ input, ...(trace ? { trace } : {}) }) as Envelope<z.infer<S>>;
  };

  return {
    name,
    async start(input, { workflowId }) {
      const handle = await DBOS.startWorkflow(registered, { workflowID: workflowId })(
        envelopeFor(input),
      );
      return handle.workflowID;
    },
    async run(input, { workflowId }) {
      const handle = await DBOS.startWorkflow(registered, { workflowID: workflowId })(
        envelopeFor(input),
      );
      return handle.getResult();
    },
  };
}

/** Counts one execution of a workflow body as `workflow.runs` (T-718 3.2); a recovery counts again. */
export async function countedRun<R>(name: string, run: () => Promise<R>): Promise<R> {
  try {
    const result = await run();
    workflowRuns.add(1, { workflow: name, outcome: 'ok' });
    return result;
  } catch (err) {
    workflowRuns.add(1, { workflow: name, outcome: 'failed' });
    throw err;
  }
}
