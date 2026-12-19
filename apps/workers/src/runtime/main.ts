/**
 * Worker process lifecycle (ADR-0026, T-701 part 1b). The entry (src/main.ts) validates the
 * environment and composes the role's services; this file owns what happens after that:
 *
 * 1. `startWorker` (boot order, role checks, DBOS launch).
 * 2. The health listener: /healthz at once, /readyz once the engine runs and the database answers.
 * 3. The drain loop and the role's scheduled jobs (CO-13), until `stop`.
 * 4. On stop: readyz 503, the loops finish their current pass, DBOS shuts down, then `onClose`.
 */
import type { Logger } from '@autopilot/observability';
import type { ScheduledJobName } from '../workflows/roles.js';
import { startHealthServer, type HealthServer } from './health.js';
import { runDrainLoop, startWorker, type RunningWorker, type StartWorkerOptions } from './start.js';

export type JobErrorReporter = (name: ScheduledJobName, err: unknown) => void;

/**
 * Logs a failed scheduled run with its class only (driver errors can quote query parameters); the
 * job runs again on its next tick.
 */
export function logJobErrors(log: Logger): JobErrorReporter {
  return (name, err) => {
    log.error('scheduled job failed', {
      component: name,
      outcome: 'failed',
      errorCode: err instanceof Error ? err.name : 'unknown',
    });
  };
}

export interface WorkerProcessOptions extends StartWorkerOptions {
  readonly health: { host: string; port: number; ping: () => Promise<void> };
  readonly log: Logger;
  /** Releases what the composition opened (database pool); runs last. */
  readonly onClose?: () => Promise<void>;
  /** Pause between empty drain passes. */
  readonly idleMs?: number;
}

export interface WorkerProcess {
  readonly worker: RunningWorker;
  readonly health: HealthServer;
  /** Resolves when the loops have ended and everything is closed. Idempotent. */
  stop(): Promise<void>;
}

export async function runWorkerProcess(opts: WorkerProcessOptions): Promise<WorkerProcess> {
  // Listen first: a liveness probe must answer while DBOS recovers workflows.
  const health = await startHealthServer(opts.health);
  let worker: RunningWorker;
  try {
    worker = await startWorker(opts);
  } catch (err) {
    await health.close();
    throw err;
  }
  const abort = new AbortController();
  const loops = Promise.all([
    runDrainLoop(worker, abort.signal, opts.idleMs),
    worker.runJobs(abort.signal, logJobErrors(opts.log)),
  ]);
  health.state.ready = true;
  let stopping: Promise<void> | undefined;
  const stop = () => {
    stopping ??= (async () => {
      health.state.stopping = true;
      abort.abort();
      try {
        // A loop that already failed was reported below; stopping still shuts the engine down.
        await loops.catch(() => undefined);
        await worker.stop();
      } finally {
        await health.close();
        await opts.onClose?.();
      }
    })();
    return stopping;
  };
  // A loop that throws (database gone) stops the process instead of leaving it half alive.
  loops.catch((err: unknown) => {
    // The class only: driver errors can quote query parameters.
    opts.log.error('worker loop failed', {
      outcome: 'failed',
      errorCode: err instanceof Error ? err.name : 'unknown',
    });
    process.exitCode = 1;
    stop().catch(() => {
      opts.log.error('worker stop failed', { outcome: 'failed' });
    });
  });
  return { worker, health, stop };
}
