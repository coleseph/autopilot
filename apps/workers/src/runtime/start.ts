/**
 * Worker process start (T-408 follow-up, ADR-0026). The order matters:
 *
 * 1. `WORKER_ROLE` is read with no default, so a task started without it fails at boot.
 * 2. Workflow registration is restricted to the role before any workflow is defined: `build`
 *    defines the process's workflows, and a name the role may not run throws there.
 * 3. DBOS gets the role's executor id, so each service recovers only its own workflows.
 * 4. The handler map is cut to the role's topics (`handlersForRole` throws on a stray one), and
 *    that map is the only list of topics the outbox dispatcher claims.
 * 5. The scheduled jobs are cut to the role the same way (`jobsForRole`, launch gate CO-13): every
 *    job today is a privacy job, so the general service runs none.
 */
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import type { OutboxTopic } from '@autopilot/contracts';
import { createPool, poolAuthFromEnv } from '@autopilot/db';
import { restrictWorkflowRegistration } from '../workflows/define.js';
import {
  createOutboxDispatcher,
  type DrainResult,
  type OutboxHandlers,
} from '../workflows/dispatcher.js';
import { configureEngine, launchEngine, shutdownEngine } from '../workflows/engine.js';
import {
  executorIdFor,
  handlersForRole,
  jobAllowed,
  jobsForRole,
  topicAllowed,
  workerRoleFromEnv,
  workflowAllowed,
  type ScheduledJobName,
  type WorkerRole,
} from '../workflows/roles.js';
import {
  createScheduler,
  scaledCadence,
  type ScheduledJobs,
  type SchedulerLog,
} from '../workflows/scheduled.js';
import { workerOutboxHandlers, workerScheduledJobs, type WorkerWiring } from './compose.js';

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
  /** Scheduled jobs this process runs; empty in the general service. */
  readonly jobs: readonly ScheduledJobName[];
  /**
   * One dispatcher pump (T-711): claims up to the free slots and starts those handlers without
   * waiting; `delivered` counts the rows taken, so 0 means nothing to do (the loop idles).
   */
  drainOnce(): Promise<DrainResult>;
  /**
   * Resolves after `ms`, when `signal` aborts, or as soon as there may be work: a row was enqueued
   * (LISTEN/NOTIFY, when the data facade supports it) or a handler slot freed up (T-711).
   */
  waitForWork(ms: number, signal: AbortSignal): Promise<void>;
  /**
   * Runs the role's scheduled jobs until `signal` aborts (T-703): each job once per period across
   * every task of the service, leased through `job_runs`.
   */
  runJobs(signal: AbortSignal, log: SchedulerLog): Promise<void>;
  stop(): Promise<void>;
}

/** This task's lease-holder id: role, host and process, as a token (T-703). */
export function schedulerOwner(role: WorkerRole): string {
  const host =
    hostname()
      .replace(/[^A-Za-z0-9.-]/g, '-')
      .slice(0, 64) || 'host';
  return `${role}:${host}:${String(process.pid)}:${randomUUID().slice(0, 8)}`;
}

/** The role's slice of a full handler map: topics of the other role are dropped, not claimed. */
export function roleHandlers(role: WorkerRole, all: OutboxHandlers): OutboxHandlers {
  const mine = Object.fromEntries(
    Object.entries(all).filter(([topic]) => topicAllowed(role, topic as OutboxTopic)),
  ) as OutboxHandlers;
  return handlersForRole(role, mine);
}

/** The role's slice of the scheduled jobs, checked like `roleHandlers` (CO-13). */
export function roleJobs(role: WorkerRole, all: ScheduledJobs): ScheduledJobs {
  const mine = Object.fromEntries(
    Object.entries(all).filter(([name]) => jobAllowed(role, name)),
  ) as ScheduledJobs;
  return jobsForRole(role, mine);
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
  // Deployed services (IAM auth) never create the dbos schema: the migrate task did, and launch verifies it.
  const auth = poolAuthFromEnv(opts.env);
  const dbosPool =
    auth === undefined
      ? undefined
      : createPool({
          connectionString: systemDatabaseUrl,
          max: 4,
          applicationName: `autopilot-dbos-${role}`,
          auth,
        });
  engine.configure({
    systemDatabaseUrl,
    executorId: executorIdFor(role),
    ...(dbosPool === undefined ? {} : { systemDatabasePool: dbosPool, runMigrations: false }),
  });
  const wiring = await opts.build(role);
  const handlers = roleHandlers(role, workerOutboxHandlers(wiring));
  const jobs = roleJobs(role, workerScheduledJobs(wiring));
  await engine.launch();
  const wake = createWake();
  const dispatcher = createOutboxDispatcher(wiring.data, handlers, { onSlotFree: wake.notify });
  // LISTEN on one pooled connection; without it (or while it reconnects) the loop polls.
  const listener =
    Object.keys(handlers).length === 0
      ? undefined
      : await wiring.data.listenOutbox?.({ onReady: wake.notify });
  return {
    role,
    topics: Object.keys(handlers) as OutboxTopic[],
    jobs: Object.keys(jobs) as ScheduledJobName[],
    drainOnce: async () => ({ delivered: await dispatcher.pump(), failed: 0 }),
    waitForWork: (ms, signal) => wake.wait(ms, signal),
    runJobs: (signal, log) =>
      createScheduler({
        data: wiring.data,
        jobs,
        owner: schedulerOwner(role),
        role,
        disabled: wiring.disabledJobs ?? [],
        log,
        ...(wiring.scheduleScale === undefined
          ? {}
          : { cadence: scaledCadence(wiring.scheduleScale), tickMs: 1000 }),
      }).run(signal),
    // Running handlers finish (and settle) before the engine stops.
    stop: async () => {
      await listener?.close();
      await dispatcher.settled();
      await engine.shutdown();
      await dbosPool?.end();
    },
  };
}

/** Waits `ms`, or until `signal` aborts; the abort listener is removed either way (T-710 d). */
function idle(ms: number, signal: AbortSignal): Promise<void> {
  return createWake().wait(ms, signal);
}

/** A latch the drain loop sleeps on: `notify` ends the current wait, or the next one at once. */
export interface Wake {
  readonly notify: () => void;
  wait(ms: number, signal: AbortSignal): Promise<void>;
}

export function createWake(): Wake {
  let pending = false;
  let wakeUp: (() => void) | undefined;
  return {
    notify: () => {
      if (wakeUp === undefined) pending = true;
      else wakeUp();
    },
    wait(ms, signal) {
      if (signal.aborted || pending) {
        pending = false;
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(t);
          signal.removeEventListener('abort', done);
          wakeUp = undefined;
          resolve();
        };
        const t = setTimeout(done, ms);
        signal.addEventListener('abort', done, { once: true });
        wakeUp = done;
      });
    },
  };
}

/**
 * Drains until `signal` aborts. After a pass that found nothing to do it waits up to `idleMs` (the
 * polling fallback), or less when the worker signals possible work (T-711).
 */
export async function runDrainLoop(
  worker: Pick<RunningWorker, 'drainOnce'> & Partial<Pick<RunningWorker, 'waitForWork'>>,
  signal: AbortSignal,
  idleMs = 2000,
): Promise<void> {
  while (!signal.aborted) {
    const r = await worker.drainOnce();
    if (r.delivered + r.failed === 0)
      await (worker.waitForWork ? worker.waitForWork(idleMs, signal) : idle(idleMs, signal));
  }
}
