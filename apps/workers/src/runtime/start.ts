/**
 * Worker process start (T-408 follow-up, ADR-0026). The order matters:
 *
 * 1. `WORKER_ROLE` is read with no default, so a task started without it fails at boot.
 * 2. Workflow registration is restricted to the role before any workflow is defined: `build`
 *    defines the process's workflows, and a name the role may not run throws there.
 * 3. DBOS gets the role's executor id, so each service recovers only its own workflows.
 * 4. The handler map is cut to the role's topics (`handlersForRole` throws on a stray one), and
 *    that map is the only list of topics `drainOutboxOnce` claims.
 */
import type { OutboxTopic } from '@autopilot/contracts';
import { restrictWorkflowRegistration } from '../workflows/define.js';
import { drainOutboxOnce, type DrainResult, type OutboxHandlers } from '../workflows/dispatcher.js';
import { configureEngine, launchEngine, shutdownEngine } from '../workflows/engine.js';
import {
  executorIdFor,
  handlersForRole,
  topicAllowed,
  workerRoleFromEnv,
  workflowAllowed,
  type WorkerRole,
} from '../workflows/roles.js';
import { workerOutboxHandlers, type WorkerWiring } from './compose.js';

export interface StartWorkerOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Builds this process's services and defines its workflows, for the role given. */
  readonly build: (role: WorkerRole) => WorkerWiring | Promise<WorkerWiring>;
  /** Engine hooks; tests replace them. */
  readonly engine?: {
    readonly configure: typeof configureEngine;
    readonly launch: typeof launchEngine;
    readonly shutdown: typeof shutdownEngine;
  };
}

export interface RunningWorker {
  readonly role: WorkerRole;
  readonly topics: readonly OutboxTopic[];
  drainOnce(limit?: number): Promise<DrainResult>;
  stop(): Promise<void>;
}

/** The role's slice of a full handler map: topics of the other role are dropped, not claimed. */
export function roleHandlers(role: WorkerRole, all: OutboxHandlers): OutboxHandlers {
  const mine = Object.fromEntries(
    Object.entries(all).filter(([topic]) => topicAllowed(role, topic as OutboxTopic)),
  ) as OutboxHandlers;
  return handlersForRole(role, mine);
}

export async function startWorker(opts: StartWorkerOptions): Promise<RunningWorker> {
  const engine = opts.engine ?? {
    configure: configureEngine,
    launch: launchEngine,
    shutdown: shutdownEngine,
  };
  const role = workerRoleFromEnv(opts.env);
  const systemDatabaseUrl = opts.env['DBOS_DATABASE_URL'] ?? opts.env['DATABASE_URL'];
  if (systemDatabaseUrl === undefined || systemDatabaseUrl === '')
    throw new Error('DATABASE_URL (or DBOS_DATABASE_URL) is required');
  restrictWorkflowRegistration((name) => workflowAllowed(role, name));
  engine.configure({ systemDatabaseUrl, executorId: executorIdFor(role) });
  const wiring = await opts.build(role);
  const handlers = roleHandlers(role, workerOutboxHandlers(wiring));
  await engine.launch();
  return {
    role,
    topics: Object.keys(handlers) as OutboxTopic[],
    drainOnce: (limit) => drainOutboxOnce(wiring.data, handlers, limit),
    stop: () => engine.shutdown(),
  };
}

/** Drains until `signal` aborts, pausing `idleMs` whenever a pass found nothing to do. */
export async function runDrainLoop(
  worker: Pick<RunningWorker, 'drainOnce'>,
  signal: AbortSignal,
  idleMs = 2000,
): Promise<void> {
  while (!signal.aborted) {
    const r = await worker.drainOnce();
    if (r.delivered + r.failed === 0)
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, idleMs);
        signal.addEventListener('abort', () => {
          clearTimeout(t);
          resolve();
        });
      });
  }
}
