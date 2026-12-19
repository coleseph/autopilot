/**
 * Process entry for both worker services (ADR-0026). The deploy composition passes `build`, which
 * creates the services for the role (database, gateway, mail, S3) and defines its workflows; this
 * file owns the boot order (see `startWorker`), the role's scheduled jobs (CO-13) and a clean stop
 * on SIGTERM.
 */
import { createLogger, installCrashHandlers } from '@autopilot/observability';
import type { ScheduledJobName } from '../workflows/roles.js';
import { runDrainLoop, startWorker, type StartWorkerOptions } from './start.js';

export type JobErrorReporter = (name: ScheduledJobName, err: unknown) => void;

/** Logs a failed scheduled run; the job runs again on its next tick. */
export function logJobErrors(env: StartWorkerOptions['env']): JobErrorReporter {
  const log = createLogger({
    service: 'workers',
    env: env['ENV'] ?? 'dev',
    version: env['APP_VERSION'] ?? '0.0.0',
  });
  return (name, err) => {
    log.error('scheduled job failed', { component: name, outcome: 'failed', err });
  };
}

export async function main(
  build: StartWorkerOptions['build'],
  env: StartWorkerOptions['env'] = process.env,
  onJobError: JobErrorReporter = logJobErrors(env),
): Promise<void> {
  const worker = await startWorker({ env, build });
  const stop = new AbortController();
  const log = createLogger({
    service: 'workers',
    env: env['ENV'] ?? 'dev',
    version: env['APP_VERSION'] ?? '0.0.0',
  });
  // T-710: an unhandled rejection or uncaught exception stops the loops, lets the engine finish
  // what it holds (bounded), and exits non-zero so the task is replaced.
  installCrashHandlers({
    report: ({ kind, errorClass, error }) => {
      log.error('fatal process error', {
        component: 'process',
        outcome: 'failed',
        event: kind,
        errorCode: errorClass,
        err: error,
      });
    },
    drain: async () => {
      stop.abort();
      await worker.stop();
    },
  });
  const onSignal = () => {
    stop.abort();
  };
  process.once('SIGTERM', onSignal);
  process.once('SIGINT', onSignal);
  await Promise.all([runDrainLoop(worker, stop.signal), worker.runJobs(stop.signal, onJobError)]);
  await worker.stop();
}
