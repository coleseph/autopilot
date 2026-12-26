/**
 * Worker process start (T-408 follow-up, ADR-0026). The order matters:
 *
 * 1. `WORKER_ROLE` is read with no default, so a task started without it fails at boot.
 * 2. Workflow registration is restricted to the role before any workflow is defined: `build`
 *    defines the process's workflows, and a name the role may not run throws there.
 * 3. DBOS gets the executor id of the slot this task leased (T-702, `WORKER_MAX_SLOTS`; without it the
 *    role's fixed id), so a task recovers only the workflows of its own slot; a task that loses its
 *    lease stops the engine and the process, and a sweep recovers slots nobody holds.
 * 4. The handler map is cut to the role's topics (`handlersForRole` throws on a stray one), and
 *    that map is the only list of topics the outbox dispatcher claims.
 * 5. The scheduled jobs are cut to the role the same way (`jobsForRole`, launch gate CO-13): every
 *    job today is a privacy job, so the general service runs none.
 */
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import type { OutboxTopic } from '@autopilot/contracts';
import { createPool, poolAuthFromEnv } from '@autopilot/db';
import { withSystemTrace } from '@autopilot/observability';
import { restrictWorkflowRegistration } from '../workflows/define.js';
import {
  createOutboxDispatcher,
  type DrainResult,
  type OutboxHandlers,
} from '../workflows/dispatcher.js';
import {
  configureEngine,
  launchEngine,
  recoverExecutors,
  shutdownEngine,
} from '../workflows/engine.js';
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
import {
  workerOutboxDeadHooks,
  workerOutboxHandlers,
  workerScheduledJobs,
  type WorkerWiring,
} from './compose.js';
import {
  acquireSlot,
  dbSlotStore,
  startSlotSweeper,
  type HeldSlot,
  type SlotLog,
  type SlotStore,
  type Timers,
} from './slots.js';

export interface StartWorkerOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Builds this process's services and defines its workflows, for the role given. */
  readonly build: (role: WorkerRole) => WorkerWiring | Promise<WorkerWiring>;
  /** Engine hooks; tests replace them. */
  readonly engine?: {
    readonly configure: typeof configureEngine;
    readonly launch: typeof launchEngine;
    readonly shutdown: typeof shutdownEngine;
    /** Re-queues other executors' unfinished workflows here (the slot sweep). */
    readonly recover?: typeof recoverExecutors;
  };
  /** Where slot events go; defaults to the console-less no-op of a test. */
  readonly log?: SlotLog;
  /** Test seams for the slot lease: the store, the clock and what "stop the process" means. */
  readonly slots?: {
    readonly store?: SlotStore;
    readonly timers?: Timers;
    readonly exit?: (code: number) => void;
    readonly sweepEveryMs?: number;
    readonly waitMs?: number;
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
  /**
   * Runs the crawl's lane loops until `signal` aborts (T-950); resolves at once in every other role.
   * Rejects when a loop fails, which stops the process like a failed drain loop.
   */
  runCrawl(signal: AbortSignal): Promise<void>;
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

const QUIET: SlotLog = { info: () => undefined, warn: () => undefined, error: () => undefined };

/** `WORKER_MAX_SLOTS` as a count, or undefined when slots are off (dev, tests). */
function slotCount(raw: string | undefined): number | undefined {
  if (raw === undefined || raw === '') return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 64) throw new Error('WORKER_MAX_SLOTS must be 1..64');
  return n;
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
  const wiring = await opts.build(role);
  const log = opts.log ?? QUIET;
  const maxSlots = slotCount(opts.env['WORKER_MAX_SLOTS']);
  let held: HeldSlot | undefined;
  const engineRecover = engine.recover ?? recoverExecutors;
  const stopEngineAndExit = async (reason: string): Promise<void> => {
    // The lease is gone or about to be: stop DBOS (bounded, it may hang with the database), then the process.
    log.error('worker slot lost, stopping', { event: 'worker.slot.exit', role, outcome: reason });
    try {
      await Promise.race([engine.shutdown(), new Promise((r) => setTimeout(r, 5_000))]);
    } finally {
      (opts.slots?.exit ?? process.exit)(1);
    }
  };
  if (maxSlots !== undefined) {
    const store =
      opts.slots?.store ??
      dbSlotStore(wiring.data, { role, holder: schedulerOwner(role), maxSlots });
    held = await acquireSlot({
      store,
      log,
      onLost: (reason) => {
        stopEngineAndExit(reason).catch(() => {
          // exit() has run or is running; nothing is left to report to.
        });
      },
      ...(opts.slots?.timers === undefined ? {} : { timers: opts.slots.timers }),
      ...(opts.slots?.waitMs === undefined ? {} : { waitMs: opts.slots.waitMs }),
    });
  }
  engine.configure({
    systemDatabaseUrl,
    executorId: executorIdFor(role, held?.slot ?? 0),
    ...(dbosPool === undefined ? {} : { systemDatabasePool: dbosPool, runMigrations: false }),
  });
  const handlers = roleHandlers(role, workerOutboxHandlers(wiring));
  const jobs = roleJobs(role, workerScheduledJobs(wiring));
  await engine.launch();
  const sweeper =
    maxSlots === undefined
      ? undefined
      : startSlotSweeper({
          store:
            opts.slots?.store ??
            dbSlotStore(wiring.data, { role, holder: schedulerOwner(role), maxSlots }),
          log,
          recover: (slot) => engineRecover([executorIdFor(role, slot)]),
          ...(opts.slots?.sweepEveryMs === undefined ? {} : { everyMs: opts.slots.sweepEveryMs }),
          ...(opts.slots?.timers === undefined ? {} : { timers: opts.slots.timers }),
        });
  const wake = createWake();
  const dispatcher = createOutboxDispatcher(wiring.data, handlers, {
    onSlotFree: wake.notify,
    deadHooks: workerOutboxDeadHooks(wiring),
  });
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
    runCrawl: (signal) => wiring.crawl?.run(signal) ?? Promise.resolve(),
    // Running handlers finish (and settle) before the engine stops.
    stop: async () => {
      await sweeper?.stop();
      await listener?.close();
      await dispatcher.settled();
      await engine.shutdown();
      // Only after the engine has stopped: a successor then finds nothing of ours still running.
      await held?.release();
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
    // Each pass is a root span: the drain's own claims and releases are system work, apart from the
    // per-message traces its handlers continue.
    const r = await withSystemTrace('outbox_drain', () => worker.drainOnce());
    if (r.delivered + r.failed === 0)
      await (worker.waitForWork ? worker.waitForWork(idleMs, signal) : idle(idleMs, signal));
  }
}
