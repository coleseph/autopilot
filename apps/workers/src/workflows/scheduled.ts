/**
 * Scheduler for cross-user jobs (T-703, launch gate CO-13). Every job, its role, cadence and
 * timeout are listed in `SCHEDULED_JOBS` (@autopilot/contracts); which process may run a job is
 * checked at boot by `jobsForRole`, the same way `handlersForRole` checks outbox topics.
 *
 * Each worker task polls `job_runs` every `tickMs` and leases the jobs that are due (FOR UPDATE SKIP
 * LOCKED), so with any number of tasks a job runs once per period. A run that throws or outlives
 * its timeout is recorded with its error code and tried again next period. On timeout the run's
 * AbortSignal fires; the outcome is recorded only once the run settles. A run that ignores the
 * signal keeps its lease: the task extends it (fenced on the lease id) every half margin until the
 * run settles, so no task starts a second copy while it still runs; if the task dies the lease
 * expires and the job runs again. The next run is due a
 * period (plus jitter) after this one ends, so after downtime an overdue job runs once, not once
 * per missed period. One structured line per run (`scheduler.run`: job, outcome, duration, error
 * code) feeds a metric. Every `checkMs` the scheduler logs `scheduler.check`, plus one
 * `scheduler.stale` line per registered job with no success for two periods; infra alarms on a
 * stale line and on missing check lines. Jobs not wired in a deployment have no row and never
 * alarm.
 *
 * Jobs stay idempotent: a task that dies mid-run loses its lease when it expires, and the job runs
 * again from the start.
 */
import {
  firstRunDelaySeconds,
  nextRunDelaySeconds,
  SCHEDULED_JOB_NAMES,
  SCHEDULED_JOBS,
  type ScheduledJobName,
} from '@autopilot/contracts';
import {
  claimDueJobs,
  ensureJobRuns,
  extendJobLease,
  finishJobRun,
  staleJobRuns,
  type DataAccess,
  type JobLease,
} from '@autopilot/db';
import { withSystemTrace, type Logger } from '@autopilot/observability';
import { outboxErrorCode } from './dispatcher.js';
import type { WorkerRole } from './roles.js';
import { schedulerRunDuration, schedulerRuns } from '../runtime/metrics.js';

import { currentOrigin } from '@autopilot/observability';
export interface ScheduledJob {
  /** `signal` aborts when the run outlives its timeout; a job should stop soon after. */
  run(signal: AbortSignal): Promise<unknown>;
}

export type ScheduledJobs = Readonly<Partial<Record<ScheduledJobName, ScheduledJob>>>;

export const HOUR_MS = 60 * 60_000;
export const DAY_MS = 24 * HOUR_MS;

/** Log event per run; the run metric keys on it (alert-rules.ts). */
export const SCHEDULER_RUN_EVENT = 'scheduler.run';
/** Logged once per stale check; infra alarms when these stop (scheduler not running anywhere). */
export const SCHEDULER_CHECK_EVENT = 'scheduler.check';
/** Logged per registered job with no success for two periods; infra alarms on any. */
export const SCHEDULER_STALE_EVENT = 'scheduler.stale';
/** Logged per check for each of the role's jobs this deployment turned off (missing config). */
export const SCHEDULER_DISABLED_EVENT = 'scheduler.disabled';
/**
 * Extra lease beyond a job's timeout. A run still going past its timeout has its lease extended
 * by this much every half of it until it settles.
 */
export const LEASE_MARGIN_SECONDS = 60;

export type SchedulerLog = Pick<Logger, 'info' | 'warn' | 'error'>;

export interface CadenceSpec {
  readonly everyMs: number;
  readonly timeoutMs: number;
  readonly staleAfterMs?: number;
}

export interface SchedulerOptions {
  readonly data: DataAccess;
  readonly jobs: ScheduledJobs;
  /** This worker task's id (a token), recorded as the lease holder. */
  readonly owner: string;
  /** This process's role: the stale check covers every SCHEDULED_JOBS entry of this role. */
  readonly role: WorkerRole;
  /** The role's jobs this deployment turned off for missing config; reported, never skipped. */
  readonly disabled?: readonly ScheduledJobName[];
  readonly log: SchedulerLog;
  /** How often to poll for due jobs. */
  readonly tickMs?: number;
  /** Cadence overrides (tests); defaults come from SCHEDULED_JOBS. */
  readonly cadence?: Partial<Record<ScheduledJobName, CadenceSpec>>;
  /** Source of jitter in [0, 1). */
  readonly random?: () => number;
  /** Lease beyond a job's timeout, in seconds (tests). */
  readonly leaseMarginSeconds?: number;
  /** How often to look for stale jobs and log `scheduler.check`. */
  readonly checkMs?: number;
}

/**
 * T-728 D7 (dev/test system test only): every job's period divided by `scale`, with a 1 s floor.
 * Only periods change. Timeouts, so leases, keep their values, and the stale limit stays at two
 * real periods, so the run exercises the same scheduler rather than a faster one.
 */
export function scaledCadence(scale: number): Record<ScheduledJobName, CadenceSpec> {
  if (!Number.isInteger(scale) || scale < 1)
    throw new Error('schedule scale must be a positive integer');
  const out = {} as Record<ScheduledJobName, CadenceSpec>;
  for (const [name, spec] of Object.entries(SCHEDULED_JOBS) as [ScheduledJobName, CadenceSpec][])
    out[name] = {
      everyMs: Math.max(1000, Math.round(spec.everyMs / scale)),
      timeoutMs: spec.timeoutMs,
      staleAfterMs: spec.staleAfterMs ?? spec.everyMs * 2,
    };
  return out;
}

export interface StaleCheck {
  /** Jobs of this role with no success in two periods, or that nothing in this process runs. */
  readonly stale: readonly ScheduledJobName[];
  /** Jobs of this role turned off for missing config. */
  readonly disabled: readonly ScheduledJobName[];
}

export interface Scheduler {
  /** Registers the jobs, then polls until `signal` aborts; resolves after running jobs settle. */
  run(signal: AbortSignal): Promise<void>;
  /** One poll: leases due jobs and starts them without waiting. Returns how many it started. */
  tick(): Promise<number>;
  /** Resolves once no job started by this scheduler is running. */
  settled(): Promise<void>;
  /** Logs `scheduler.check` and one `scheduler.stale` per stale registered job. Returns them. */
  checkStale(): Promise<StaleCheck>;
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
  const marginSeconds = opts.leaseMarginSeconds ?? LEASE_MARGIN_SECONDS;
  const checkMs = opts.checkMs ?? 60_000;
  const names = Object.keys(opts.jobs) as ScheduledJobName[];
  const spec = (name: ScheduledJobName): CadenceSpec =>
    opts.cadence?.[name] ?? SCHEDULED_JOBS[name];
  const running = new Map<ScheduledJobName, Promise<void>>();
  const request = (reason: string) => ({
    scope: 'job_scheduler' as const,
    reason,
    trace: currentOrigin(),
  });

  /**
   * Keeps the lease while a run that ignored its abort is still going, so no task starts a second
   * copy. Logs `abandoned` once, and `lease_lost` if another task took the job over anyway.
   */
  async function holdLease(
    lease: JobLease,
    name: ScheduledJobName,
    run: Promise<unknown>,
    started: number,
  ): Promise<void> {
    const settledRun = run.then(() => true);
    let logged = false;
    for (;;) {
      let timer: NodeJS.Timeout | undefined;
      const done = await Promise.race([
        settledRun,
        new Promise<false>((resolve) => {
          timer = setTimeout(
            () => {
              resolve(false);
            },
            (marginSeconds * 1000) / 2,
          );
        }),
      ]);
      clearTimeout(timer);
      if (done) return;
      if (!logged) {
        logged = true;
        opts.log.error('scheduled job ignored its timeout', {
          event: SCHEDULER_RUN_EVENT,
          component: name,
          outcome: 'abandoned',
          durationMs: Date.now() - started,
          errorCode: 'timeout',
        });
      }
      let held: boolean;
      try {
        held = await opts.data.withSystemTxIfAny(
          request('scheduler extend'),
          (tx) => extendJobLease(tx, lease, marginSeconds),
          (ok) => (ok ? 1 : 0),
        );
      } catch {
        held = true; // database blip: try again next half margin; the lease may still hold
      }
      if (!held) {
        // Taken over: finishJobRun will be refused and log lease_lost once the run settles.
        await run;
        return;
      }
    }
  }

  async function execute(lease: JobLease): Promise<void> {
    const name = lease.name as ScheduledJobName;
    const job = opts.jobs[name];
    const { everyMs, timeoutMs } = spec(name);
    const started = Date.now();
    const abort = new AbortController();
    const run: Promise<string | null> = (async () => {
      if (job === undefined) throw new Error('no job');
      await withSystemTrace(name, () => job.run(abort.signal));
    })().then(
      () => null,
      (err: unknown) => (abort.signal.aborted ? 'timeout' : outboxErrorCode(err)),
    );
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<'timed_out'>((resolve) => {
      timer = setTimeout(() => {
        resolve('timed_out');
      }, timeoutMs);
    });
    let errorCode = await Promise.race([run, timedOut]);
    clearTimeout(timer);
    if (errorCode === 'timed_out') {
      abort.abort();
      errorCode = 'timeout';
      await holdLease(lease, name, run, started);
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
    schedulerRuns.add(1, { job: name, outcome });
    schedulerRunDuration.record(durationMs, { job: name });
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
            (n) => Math.ceil(spec(n as ScheduledJobName).timeoutMs / 1000) + marginSeconds,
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
    async checkStale() {
      // Every job of this role, not only the ones registered here: a job left out of a deployment
      // must still alarm (F-03). A job of the other role is never this scheduler's to report.
      const mine = SCHEDULED_JOB_NAMES.filter((n) => SCHEDULED_JOBS[n].role === opts.role);
      const off = new Set(opts.disabled ?? []);
      const disabled = mine.filter((n) => off.has(n));
      const expected = mine.filter((n) => !off.has(n));
      const aged = await opts.data.withSystemTxIfAny(
        request('scheduler check'),
        (tx) =>
          staleJobRuns(
            tx,
            expected.map((n) => {
              const { everyMs, staleAfterMs } = spec(n);
              return { name: n, everyMs, ...(staleAfterMs === undefined ? {} : { staleAfterMs }) };
            }),
          ),
        () => 0,
      );
      for (const s of aged) {
        opts.log.error('scheduled job is stale', {
          event: SCHEDULER_STALE_EVENT,
          component: s.name,
          outcome: 'stale',
          ageSeconds: s.ageSeconds,
        });
      }
      // Expected here but not wired, and not reported as turned off: nothing will ever run it.
      const unwired = expected.filter((n) => !names.includes(n));
      for (const n of unwired) {
        opts.log.error('scheduled job is not wired', {
          event: SCHEDULER_STALE_EVENT,
          component: n,
          outcome: 'unwired',
        });
      }
      for (const n of disabled) {
        opts.log.warn('scheduled job is turned off', {
          event: SCHEDULER_DISABLED_EVENT,
          component: n,
          outcome: 'off',
        });
      }
      const stale = [...aged.map((s) => s.name as ScheduledJobName), ...unwired].sort();
      opts.log.info('scheduler check', {
        event: SCHEDULER_CHECK_EVENT,
        role: opts.role,
        count: stale.length,
      });
      return { stale, disabled };
    },
    async run(signal) {
      if (names.length > 0) {
        // The scheduler's own bookkeeping is system work: each registration, poll and check is a root span.
        await withSystemTrace('job_scheduler', () =>
          opts.data.withSystemTx(request('scheduler register'), (tx) =>
            ensureJobRuns(tx, names, (n) =>
              firstRunDelaySeconds(spec(n as ScheduledJobName).everyMs, random()),
            ),
          ),
        );
      }
      let nextCheck = 0;
      while (!signal.aborted) {
        try {
          await withSystemTrace('job_scheduler', () => scheduler.tick());
        } catch (err) {
          opts.log.error('scheduler poll failed', {
            event: SCHEDULER_RUN_EVENT,
            outcome: 'poll_failed',
            errorCode: outboxErrorCode(err),
          });
        }
        if (Date.now() >= nextCheck) {
          nextCheck = Date.now() + checkMs;
          try {
            await withSystemTrace('job_scheduler', () => scheduler.checkStale());
          } catch (err) {
            opts.log.error('scheduler check failed', {
              event: SCHEDULER_CHECK_EVENT,
              outcome: 'check_failed',
              errorCode: outboxErrorCode(err),
            });
          }
        }
        await pause(tickMs, signal);
      }
      await scheduler.settled();
    },
  };
  return scheduler;
}
