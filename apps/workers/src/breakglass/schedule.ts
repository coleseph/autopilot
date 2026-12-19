/**
 * The scheduled break-glass review (T-512 part 2c-2d, CO-15). Once an hour (and at least daily) the job
 * asks the review function for sessions that have ended and have no review mark, reviews each one
 * against the database log, and marks it reviewed. A session that cannot be reviewed stays unmarked, so
 * the next run tries again, and it pages when it is past the 24 hour deadline. A job that never runs is
 * caught by the missing-heartbeat alarm in infra (docs/runbooks/infra.md).
 */
import { z } from 'zod';
import { BREAKGLASS_DB_LOGIN, LOG_LAG_TOLERANCE_MS } from './review.js';
import type { LogWindow, PgauditSource, ReviewInput, ReviewResult } from './review.js';

export interface DueReview {
  readonly id: string;
  readonly incidentId: string;
  readonly requesterId: string;
  /** Epoch ms: the session's issue time and its end. */
  readonly windowFrom: number;
  readonly windowTo: number;
  readonly overdue: boolean;
}

/** The review function (infra `Breakglass.reviewer`); the real port invokes the Lambda. */
export interface ReviewBroker {
  dueReviews(): Promise<readonly DueReview[]>;
  markReviewed(id: string): Promise<void>;
}

export interface ScheduleDeps {
  readonly broker: ReviewBroker;
  readonly review: (input: ReviewInput) => Promise<ReviewResult>;
  readonly page: (message: string) => void;
}

export interface ScheduleSummary {
  readonly due: number;
  readonly reviewed: number;
  readonly failed: number;
}

export async function runBreakglassReviews(deps: ScheduleDeps): Promise<ScheduleSummary> {
  const due = await deps.broker.dueReviews();
  let reviewed = 0;
  let failed = 0;
  for (const d of due) {
    try {
      await deps.review({
        requestId: d.id,
        incidentId: d.incidentId,
        requesterId: d.requesterId,
        window: { from: new Date(d.windowFrom), to: new Date(d.windowTo) },
      });
      // Marked only after every user was told; a failure above leaves the session due for the next run.
      await deps.broker.markReviewed(d.id);
      reviewed += 1;
    } catch (error) {
      failed += 1;
      const why = error instanceof Error ? error.message : 'unknown error';
      if (d.overdue)
        deps.page(
          `break-glass review of request ${d.id} (incident ${d.incidentId}) is overdue: ${why}`,
        );
    }
  }
  return { due: due.length, reviewed, failed };
}

/** The slice of CloudWatch Logs the source needs; the real port wraps FilterLogEvents and DescribeLogStreams. */
export interface DbLogs {
  /** Every event in [startTime, endTime] matching the filter pattern, all pages. */
  filterEvents(query: {
    startTime: number;
    endTime: number;
    filterPattern: string;
  }): Promise<readonly { message: string; timestamp: number }[]>;
  /** The newest event time of any stream in the log group, or null when it is empty. */
  newestEventTime(): Promise<number | null>;
}

/** pgaudit lines of the break-glass login from the RDS log group, and how far the export has caught up. */
export function createCloudWatchPgauditSource(logs: DbLogs): PgauditSource {
  return {
    async fetch(window: LogWindow) {
      const events = await logs.filterEvents({
        startTime: window.from.getTime(),
        endTime: window.to.getTime() + LOG_LAG_TOLERANCE_MS,
        filterPattern: `"${BREAKGLASS_DB_LOGIN}"`,
      });
      const newest = await logs.newestEventTime();
      return {
        lines: events.map((e) => e.message),
        coveredUntil: new Date(newest ?? 0),
      };
    },
  };
}

const DueRow = z.object({
  id: z.string(),
  incidentId: z.string(),
  requesterId: z.string(),
  windowFrom: z.number().int(),
  windowTo: z.number().int(),
  overdue: z.boolean(),
});
const Envelope = z.union([
  z.object({ ok: z.literal(true), value: z.unknown() }),
  z.object({ ok: z.literal(false), reason: z.string() }),
]);

/** Calls the review Lambda (injected: the production call is `lambda:Invoke` with the privacy role). */
export type ReviewInvoke = (payload: Record<string, unknown>) => Promise<unknown>;

export function createLambdaReviewBroker(invoke: ReviewInvoke): ReviewBroker {
  return {
    async dueReviews() {
      const out = Envelope.safeParse(await invoke({ op: 'due_reviews' }));
      if (!out.success || !out.data.ok) throw new Error('break-glass review list failed');
      return z.array(DueRow).parse(out.data.value);
    },
    async markReviewed(id) {
      const out = Envelope.safeParse(await invoke({ op: 'mark_reviewed', id }));
      if (!out.success) throw new Error('break-glass review mark failed');
      // "already reviewed" is fine (a previous run marked it); anything else must not pass silently.
      if (!out.data.ok && out.data.reason !== 'already_reviewed')
        throw new Error(`break-glass review mark refused: ${out.data.reason}`);
    },
  };
}
