/**
 * Scheduler for cross-user jobs (T-703, launch gate CO-13). Every job, its role, cadence and
 * timeout are listed in `SCHEDULED_JOBS` (@autopilot/contracts); which process may run a job is
 * checked at boot by `jobsForRole`, the same way `handlersForRole` checks outbox topics.
 *
 * Each worker task polls `job_runs` every `tickMs` and leases the jobs that are due (FOR UPDATE SKIP
 * LOCKED), so with any number of tasks a job runs once per period. A run that throws or outlives
 * its timeout is recorded with its error code and tried again next period. The next run is due a
 * period (plus jitter) after this one ends, so after downtime an overdue job runs once, not once
 * per missed period. One structured line per run (`scheduler.run`: job, outcome, duration, error
 * code) feeds a metric and a per-job missed-heartbeat alarm (infra observability).
 *
 * Jobs stay idempotent: a task that dies mid-run loses its lease when it expires, and the job runs
 * again from the start.
 */
import {
  firstRunDelaySeconds,
  nextRunDelaySeconds,
  SCHEDULED_JOBS,
  type ScheduledJobName,
} from '@autopilot/contracts';
import {
  claimDueJobs,
  ensureJobRuns,
  finishJobRun,
  type DataAccess,
  type JobLease,
} from '@autopilot/db';
import { currentTraceId, type Logger } from '@autopilot/observability';
import { outboxErrorCode } from './dispatcher.js';

export interface ScheduledJob {
  run(): Promise<unknown>;
}

export type ScheduledJobs = Readonly<Partial<Record<ScheduledJobName, ScheduledJob>>>;

export const HOUR_MS = 60 * 60_000;
export const DAY_MS = 24 * HOUR_MS;

/** Log event per run; the metric filter and the heartbeat alarms key on it (alert-rules.ts). */
export const SCHEDULER_RUN_EVENT = 'scheduler.run';
/** Extra lease beyond a job's timeout, so the lease never ends while the run is still settling. */
export const LEASE_MARGIN_SECONDS = 60;

export type SchedulerLog = Pick<Logger, 'info' | 'error'>;

export interface CadenceSpec {
  readonly everyMs: number;
  readonly timeoutMs: number;
}

export interface SchedulerOptions {
  readonly data: DataAccess;
  readonly jobs: ScheduledJobs;
  /** This worker task's id (a token), recorded as the lease holder. */
  readonly owner: string;
  readonly log: SchedulerLog;
  /** How often to poll for due jobs. */
  readonly tickMs?: number;
  /** Cadence overrides (tests); defaults come from SCHEDULED_JOBS. */
  readonly cadence?: Partial<Record<ScheduledJobName, CadenceSpec>>;
  /** Source of jitter in [0, 1). */
  readonly random?: () => number;
}

export interface Scheduler {
  /** Registers the jobs, then polls until `signal` aborts; resolves after running jobs settle. */
  run(signal: AbortSignal): Promise<void>;
  /** One poll: leases due jobs and starts them without waiting. Returns how many it started. */
  tick(): Promise<number>;
  /** Resolves once no job started by this scheduler is running. */
  settled(): Promise<void>;
}

class JobTimeout extends Error {
  override readonly name = 'timeout';
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(t);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const t = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

export function createScheduler(opts: SchedulerOptions): Scheduler {
  const tickMs = opts.tickMs ?? 5000;
  const random = opts.random ?? Math.random;
  const names = Object.keys(opts.jobs) as ScheduledJobName[];
  const spec = (name: ScheduledJobName): CadenceSpec =>
    opts.cadence?.[name] ?? SCHEDULED_JOBS[name];
  const running = new Map<ScheduledJobName, Promise<void>>();
  const request = (reason: string) => ({
    scope: 'job_scheduler' as const,
    reason,
    traceId: currentTraceId() ?? 'scheduler',
  });

  async function execute(lease: JobLease): Promise<void> {
    const name = lease.name as ScheduledJobName;
    const job = opts.jobs[name];
    const { everyMs, timeoutMs } = spec(name);
    const started = Date.now();
    let timer: NodeJS.Timeout | undefined;
    let errorCode: string | null = null;
    try {
      if (job === undefined) throw new Error('no job');
      await Promise.race([
        job.run(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new JobTimeout());
          }, timeoutMs);
        }),
      ]);
    } catch (err) {
      errorCode = err instanceof JobTimeout ? 'timeout' : outboxErrorCode(err);
    } finally {
      clearTimeout(timer);
    }
    const durationMs = Date.now() - started;
    const owned = await opts.data.withSystemTxIfAny(
      request('scheduler finish'),
      (tx) => finishJobRun(tx, lease, nextRunDelaySeconds(everyMs, random()), errorCode),
      (ok) => (ok ? 1 : 0),
    );
    const outcome = !owned ? 'lease_lost' : errorCode === null ? 'ok' : 'failed';
    const fields = {
      event: SCHEDULER_RUN_EVENT,
      component: name,
      outcome,
      durationMs,
      ...(errorCode === null ? {} : { errorCode }),
    };
    if (outcome === 'ok') opts.log.info('scheduled job ran', fields);
    else opts.log.error('scheduled job did not complete', fields);
  }

  const scheduler: Scheduler = {
    async tick() {
      const idle = names.filter((n) => !running.has(n));
      if (idle.length === 0) return 0;
      const leases = await opts.data.withSystemTxIfAny(
        request('scheduler claim'),
        (tx) =>
          claimDueJobs(
            tx,
            idle,
            opts.owner,
            (n) => Math.ceil(spec(n as ScheduledJobName).timeoutMs / 1000) + LEASE_MARGIN_SECONDS,
          ),
        (l) => l.length,
      );
      for (const lease of leases) {
        const name = lease.name as ScheduledJobName;
        const p = execute(lease)
          .catch((err: unknown) => {
            // Recording the outcome failed (database down): the lease expires and the job runs again.
            opts.log.error('scheduled job outcome not recorded', {
              event: SCHEDULER_RUN_EVENT,
              component: name,
              outcome: 'unrecorded',
              errorCode: outboxErrorCode(err),
            });
          })
          .finally(() => {
            running.delete(name);
          });
        running.set(name, p);
      }
      return leases.length;
    },
    async settled() {
      while (running.size > 0) await Promise.allSettled([...running.values()]);
    },
    async run(signal) {
      if (names.length === 0) return;
      await opts.data.withSystemTx(request('scheduler register'), (tx) =>
        ensureJobRuns(tx, names, (n) =>
          firstRunDelaySeconds(spec(n as ScheduledJobName).everyMs, random()),
        ),
      );
      while (!signal.aborted) {
        try {
          await scheduler.tick();
        } catch (err) {
          opts.log.error('scheduler poll failed', {
            event: SCHEDULER_RUN_EVENT,
            outcome: 'poll_failed',
            errorCode: outboxErrorCode(err),
          });
        }
        await pause(tickMs, signal);
      }
      await scheduler.settled();
    },
  };
  return scheduler;
}
