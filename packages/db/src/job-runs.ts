/**
 * Scheduler leases (T-703). Run under system scope `job_scheduler`: `ensureJobRuns` once at boot
 * (audited), `claimDueJobs` on every tick and `finishJobRun` after each run through
 * `withSystemTxIfAny` (audited only when a row is touched).
 *
 * A claim takes every due, unlocked job among `names` with FOR UPDATE SKIP LOCKED, so two tasks
 * never claim the same job. `finishJobRun` is fenced on the claim's `leaseId`: a task whose lease
 * ran out (another task re-claimed the job) changes nothing. The next due time is counted from the
 * end of the run, so after downtime an overdue job runs once and then keeps its period.
 */
import { JOB_ERROR_CODE } from '@autopilot/contracts';
import { and, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { jobRuns } from './schema/platform.js';
import type { Tx } from './tx.js';

export interface JobLease {
  readonly name: string;
  readonly leaseId: string;
}

export interface JobRunState {
  readonly name: string;
  readonly dueAt: Date;
  readonly lockedBy: string | null;
  readonly lastOkAt: Date | null;
  readonly lastErrorCode: string | null;
}

const OWNER = /^[A-Za-z0-9_.:-]{1,128}$/;

function assertSeconds(what: string, seconds: number, max: number): void {
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > max)
    throw new Error(`${what} must be 0..${String(max)} seconds`);
}

/** Adds a row for each job not yet known, first due `firstDueSeconds(name)` from now. Returns how many. */
export async function ensureJobRuns(
  tx: Tx,
  names: readonly string[],
  firstDueSeconds: (name: string) => number,
): Promise<number> {
  if (names.length === 0) return 0;
  const rows = names.map((name) => {
    const s = firstDueSeconds(name);
    assertSeconds('first due', s, 86_400);
    return { name, dueAt: sql`now() + make_interval(secs => ${s})` };
  });
  const added = await tx
    .insert(jobRuns)
    .values(rows)
    .onConflictDoNothing({ target: jobRuns.name })
    .returning({ name: jobRuns.name });
  return added.length;
}

/** Leases every due, unlocked job among `names` to `owner` for `leaseSeconds`. */
export async function claimDueJobs(
  tx: Tx,
  names: readonly string[],
  owner: string,
  leaseSeconds: (name: string) => number,
): Promise<JobLease[]> {
  if (!OWNER.test(owner)) throw new Error('scheduler owner must be a token');
  if (names.length === 0) return [];
  const due = await tx
    .select({ name: jobRuns.name })
    .from(jobRuns)
    .where(
      and(
        inArray(jobRuns.name, [...names]),
        lte(jobRuns.dueAt, sql`now()`),
        or(isNull(jobRuns.lockedUntil), lte(jobRuns.lockedUntil, sql`now()`)),
      ),
    )
    .for('update', { skipLocked: true });
  const leases: JobLease[] = [];
  for (const { name } of due) {
    const s = leaseSeconds(name);
    assertSeconds('lease', s, 86_400);
    const [row] = await tx
      .update(jobRuns)
      .set({
        lockedBy: owner,
        lockedUntil: sql`now() + make_interval(secs => ${s})`,
        leaseId: sql`gen_random_uuid()`,
        lastStartedAt: sql`now()`,
      })
      .where(eq(jobRuns.name, name))
      .returning({ name: jobRuns.name, leaseId: jobRuns.leaseId });
    if (row?.leaseId) leases.push({ name: row.name, leaseId: row.leaseId });
  }
  return leases;
}

/**
 * Extends a held lease to `leaseSeconds` from now (a run still going past its timeout). Fenced on
 * the claim's `leaseId`; returns false when the lease was lost.
 */
export async function extendJobLease(
  tx: Tx,
  lease: JobLease,
  leaseSeconds: number,
): Promise<boolean> {
  assertSeconds('lease', leaseSeconds, 86_400);
  const rows = await tx
    .update(jobRuns)
    .set({ lockedUntil: sql`now() + make_interval(secs => ${leaseSeconds})` })
    .where(and(eq(jobRuns.name, lease.name), eq(jobRuns.leaseId, lease.leaseId)))
    .returning({ name: jobRuns.name });
  return rows.length > 0;
}

/**
 * Ends a claimed run: next due `nextDueSeconds` from now, lease released, outcome recorded
 * (`errorCode` null for success; a non-token code is stored as `unknown`). Returns false when the
 * lease was lost and nothing changed.
 */
export async function finishJobRun(
  tx: Tx,
  lease: JobLease,
  nextDueSeconds: number,
  errorCode: string | null,
): Promise<boolean> {
  assertSeconds('next due', nextDueSeconds, 31 * 86_400);
  const code = errorCode === null ? null : JOB_ERROR_CODE.test(errorCode) ? errorCode : 'unknown';
  const rows = await tx
    .update(jobRuns)
    .set({
      dueAt: sql`now() + make_interval(secs => ${nextDueSeconds})`,
      lockedBy: null,
      lockedUntil: null,
      leaseId: null,
      ...(code === null ? { lastOkAt: sql`now()`, lastErrorCode: null } : { lastErrorCode: code }),
    })
    .where(and(eq(jobRuns.name, lease.name), eq(jobRuns.leaseId, lease.leaseId)))
    .returning({ name: jobRuns.name });
  return rows.length > 0;
}

/** Current state of the given jobs (ops views and tests). */
export async function readJobRuns(tx: Tx, names: readonly string[]): Promise<JobRunState[]> {
  if (names.length === 0) return [];
  return tx
    .select({
      name: jobRuns.name,
      dueAt: jobRuns.dueAt,
      lockedBy: jobRuns.lockedBy,
      lastOkAt: jobRuns.lastOkAt,
      lastErrorCode: jobRuns.lastErrorCode,
    })
    .from(jobRuns)
    .where(inArray(jobRuns.name, [...names]));
}

export interface StaleJobSpec {
  readonly name: string;
  /** The job's period; it is stale after `stalePeriods` periods without a success. */
  readonly everyMs: number;
  /** Overrides `stalePeriods` x `everyMs` (a long-poll job, whose period is only a pause). */
  readonly staleAfterMs?: number;
}

export interface StaleJob {
  readonly name: string;
  /** Seconds since the last success (or since the job was registered, if it never succeeded). */
  readonly ageSeconds: number;
}

/**
 * Registered jobs among `specs` with no success for `stalePeriods` periods, counted from the last
 * success or, for a job that never succeeded, from registration. A job with no row (not wired in
 * this deployment) is never stale.
 */
export async function staleJobRuns(
  tx: Tx,
  specs: readonly StaleJobSpec[],
  stalePeriods = 2,
): Promise<StaleJob[]> {
  if (specs.length === 0) return [];
  if (!Number.isInteger(stalePeriods) || stalePeriods < 1 || stalePeriods > 10)
    throw new Error('stalePeriods must be 1..10');
  const limits = new Map<string, number>();
  for (const s of specs) {
    const seconds = Math.ceil((s.staleAfterMs ?? s.everyMs * stalePeriods) / 1000);
    assertSeconds('stale limit', seconds, 10 * 31 * 86_400);
    limits.set(s.name, seconds);
  }
  const rows = await tx
    .select({
      name: jobRuns.name,
      ageSeconds: sql<number>`floor(extract(epoch from now() - coalesce(${jobRuns.lastOkAt}, ${jobRuns.createdAt})))::int`,
    })
    .from(jobRuns)
    .where(inArray(jobRuns.name, [...limits.keys()]));
  return rows
    .filter((r) => r.ageSeconds > (limits.get(r.name) ?? Number.POSITIVE_INFINITY))
    .sort((a, b) => a.name.localeCompare(b.name));
}
