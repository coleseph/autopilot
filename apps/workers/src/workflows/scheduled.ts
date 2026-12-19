/**
 * Scheduled jobs (launch gate CO-13). A job is a function the worker runs on an interval: once at
 * boot, then every `everyMs`. Which process may run a job is decided by `SCHEDULED_JOB_ROLES` and
 * checked at boot by `jobsForRole`, the same way `handlersForRole` checks outbox topics.
 *
 * Jobs must be idempotent, because every task of the privacy service runs them: the deletion
 * scheduler starts workflows by request id (a second start joins the first), and the retention
 * purge deletes only rows that are already due.
 */
import type { ScheduledJobName } from './roles.js';

export interface ScheduledJob {
  /** Interval between runs, in milliseconds. */
  readonly everyMs: number;
  run(): Promise<unknown>;
}

export type ScheduledJobs = Readonly<Partial<Record<ScheduledJobName, ScheduledJob>>>;

export const HOUR_MS = 60 * 60_000;
export const DAY_MS = 24 * HOUR_MS;

/** Waits `ms`, or less if `signal` aborts (or already has). */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const t = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        resolve();
      },
      { once: true },
    );
  });
}

/** Runs one job on its interval until `signal` aborts. A failed run is reported and retried next tick. */
async function loop(
  name: ScheduledJobName,
  job: ScheduledJob,
  signal: AbortSignal,
  onError: (name: ScheduledJobName, err: unknown) => void,
): Promise<void> {
  while (!signal.aborted) {
    try {
      await job.run();
    } catch (err) {
      onError(name, err);
    }
    await pause(job.everyMs, signal);
  }
}

/** Runs every job in `jobs` until `signal` aborts. Pass the map through `jobsForRole` first. */
export async function runScheduledJobs(
  jobs: ScheduledJobs,
  signal: AbortSignal,
  onError: (name: ScheduledJobName, err: unknown) => void,
): Promise<void> {
  const entries = Object.entries(jobs) as [ScheduledJobName, ScheduledJob][];
  await Promise.all(entries.map(([name, job]) => loop(name, job, signal, onError)));
}
