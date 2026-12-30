/**
 * Posting reports (CO-16 part 1, TM-DSC-02). Runs in the caller's user transaction (RLS), and every
 * query still names the user. One report per user per job (the unique index), so the count of
 * distinct reporters is kept by a trigger (migration 0075) and no code reads across users.
 */
import type { PostingReportReason } from '@autopilot/contracts';
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

/**
 * True when the posting is one this user can see: a match on any of their profiles or an
 * application of theirs. Reporting a job the user never saw is a not-found, the same as another
 * user's resource.
 */
export async function userKnowsJob(tx: Tx, userId: string, jobId: string): Promise<boolean> {
  const res = await tx.execute(sql`
    SELECT 1 FROM matches WHERE user_id = ${userId} AND job_id = ${jobId}
    UNION ALL
    SELECT 1 FROM applications WHERE user_id = ${userId} AND job_id = ${jobId}
    LIMIT 1`);
  return res.rows.length > 0;
}

export interface PostingReportInput {
  readonly userId: string;
  readonly jobId: string;
  readonly reason: PostingReportReason;
  /** The user's own words, at most 500 characters; null when none. */
  readonly note: string | null;
}

/**
 * Records the report once per user per job and, the first time, takes the posting out of the
 * user's queue: their scored matches for it become skipped (reason `other`). A repeat report is a
 * no-op that keeps the first reason. Returns whether a new report was written.
 */
export async function reportPosting(tx: Tx, input: PostingReportInput): Promise<boolean> {
  const res = await tx.execute<{ id: string }>(sql`
    INSERT INTO posting_reports (user_id, job_id, reason, note)
    VALUES (${input.userId}, ${input.jobId}, ${input.reason}, ${input.note})
    ON CONFLICT (user_id, job_id) DO NOTHING
    RETURNING id`);
  const created = res.rows.length > 0;
  if (created) {
    await tx.execute(sql`
      UPDATE matches SET status = 'skipped', skip_reason = 'other', skipped_at = now(), updated_at = now()
      WHERE user_id = ${input.userId} AND job_id = ${input.jobId} AND status = 'scored'`);
  }
  return created;
}

/** How many distinct users have reported the posting, and whether it is flagged for review. */
export async function postingFlag(
  tx: Tx,
  jobId: string,
): Promise<{ readonly count: number; readonly flagged: boolean }> {
  const res = await tx.execute<{ report_count: number; flagged_at: string | null }>(
    sql`SELECT report_count, flagged_at FROM posting_report_flags WHERE job_id = ${jobId}`,
  );
  const r = res.rows[0];
  return r === undefined
    ? { count: 0, flagged: false }
    : { count: r.report_count, flagged: r.flagged_at !== null };
}
