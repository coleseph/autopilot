/**
 * T-728 step 8 (docs/design/T-728.md section 3): a posting that leaves its board closes the job
 * (T-706), and the application on it follows the closure rule.
 *
 * The real path runs end to end: the fixture board drops the posting, the scheduler claims the
 * board, discovery lists it and `reconcileBoardListing` marks the job missing, and a second
 * complete listing closes it. Two things stand in for wall-clock time, through `ClosureDb`:
 * - the board is made due now before each listing (its adaptive cadence is hours, not scaled);
 * - the first absence is moved `CLOSE_AFTER_HOURS` into the past, so the second listing is the
 *   "absent again six hours later" one. SCHEDULE_SCALE scales job periods, not this SQL rule.
 * The board keeps one other posting, because an empty listing is never reconciled (it looks like
 * an outage) and the mass-close guard must not hold a one-job board.
 *
 * Raw SQL stays in the journey file (semgrep autopilot.sql-raw-outside-db), behind ClosureDb.
 */
import { PRE_SUBMIT_STATES } from '../../../packages/core/src/index.js';
import { CLOSE_AFTER_HOURS } from '../../../packages/db/src/job-closure.js';
import type { BoardVendor, FixturePosting } from '../../../fixtures/system/src/index.js';
import type { Pool } from 'pg';
import { waitFor } from '../wait.js';

export interface JobClosureState {
  readonly missingCount: number;
  readonly closed: boolean;
}

export interface ApplicationClosureState {
  readonly state: string;
  /** Reason of the application's latest event. */
  readonly reason: string | null;
}

/** The journey's database seams for this step (implemented with raw SQL in the journey file). */
export interface ClosureDb {
  readonly pool: Pool;
  /** Makes the board due now, so the scheduler's next tick lists it. */
  makeBoardDue(boardId: string): Promise<void>;
  /** Moves the job's first absence `hours` into the past. */
  backdateAbsence(jobId: string, hours: number): Promise<void>;
  job(jobId: string): Promise<JobClosureState>;
  application(applicationId: string): Promise<ApplicationClosureState>;
}

export interface BoardControls {
  set(vendor: BoardVendor, token: string, postings: readonly FixturePosting[]): void;
}

export interface CloseJobInput {
  readonly db: ClosureDb;
  readonly boards: BoardControls;
  readonly board: { readonly id: string; readonly vendor: BoardVendor; readonly token: string };
  readonly jobId: string;
  /** The posting(s) that stay on the board, so the listing is complete and non-empty. */
  readonly remaining: readonly FixturePosting[];
  readonly applicationId: string;
  readonly timeoutMs?: number;
}

export interface CloseJobResult {
  readonly before: ApplicationClosureState;
  readonly after: ApplicationClosureState;
  /** What T-706 requires of the application, given its state when the job closed. */
  readonly expected: 'needs_you_job_closed' | 'unchanged';
}

const PRE_SUBMIT: ReadonlySet<string> = new Set<string>(PRE_SUBMIT_STATES);

/** T-706 part 2: only applications still before submission move (to needs_you, job_closed). */
export function expectedAfterClosure(state: string): CloseJobResult['expected'] {
  return PRE_SUBMIT.has(state) ? 'needs_you_job_closed' : 'unchanged';
}

export async function closeJobByRemovingPosting(input: CloseJobInput): Promise<CloseJobResult> {
  const { db, board, jobId, applicationId } = input;
  const timeoutMs = input.timeoutMs ?? 120_000;
  const before = await db.application(applicationId);
  input.boards.set(board.vendor, board.token, input.remaining);

  await db.makeBoardDue(board.id);
  await waitFor('posting marked missing', {
    pool: db.pool,
    timeoutMs,
    probe: async () => {
      const j = await db.job(jobId);
      return { done: j.missingCount >= 1, seen: `missing_count ${String(j.missingCount)}` };
    },
  });

  await db.backdateAbsence(jobId, CLOSE_AFTER_HOURS);
  await db.makeBoardDue(board.id);
  await waitFor('job closed', {
    pool: db.pool,
    timeoutMs,
    probe: async () => {
      const j = await db.job(jobId);
      return {
        done: j.closed,
        seen: `closed ${String(j.closed)}, missing_count ${String(j.missingCount)}`,
      };
    },
  });

  const expected = expectedAfterClosure(before.state);
  const after =
    expected === 'unchanged'
      ? await db.application(applicationId)
      : await waitFor('application on the closed job raised to needs_you', {
          pool: db.pool,
          timeoutMs,
          probe: async () => {
            const a = await db.application(applicationId);
            return {
              done: a.state === 'needs_you' && a.reason === 'job_closed',
              seen: `application ${a.state} (${a.reason ?? 'no reason'})`,
              value: a,
            };
          },
        });
  if (after === undefined) throw new Error('the needs_you wait returned no state');
  return { before, after, expected };
}
