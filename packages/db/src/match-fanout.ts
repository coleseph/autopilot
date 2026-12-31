/**
 * The match fan-out (T-705 section 5). Run under system scope `match_fanout`, one transaction per
 * call. `app_match_fanout` picks up to `batch` due profiles, stalest first, inserts one
 * `workflow.match_profile` outbox row each (key `match_profile:<profile>:edit|cycle:<db hour>`),
 * and stamps `match_enqueued_at`. The bucket hour comes from the database clock. It returns counts
 * only.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

/** Profiles per call; the function accepts 1 to 1000. */
export const MATCH_FANOUT_BATCH = 500;
/** Users not seen for this many days are left out (T-705 D6). */
export const MATCH_FANOUT_INACTIVE_DAYS = 30;

export interface MatchFanoutCounts {
  /** Profiles enqueued by this call. */
  readonly enqueued: number;
  /** Due profiles left out because their user is inactive (not seen in `inactiveDays`, or not active). */
  readonly skippedInactive: number;
  /** Due profiles left out because their user is over today's model budget. */
  readonly skippedBudget: number;
}

export async function matchFanoutBatch(
  tx: Tx,
  opts: { readonly batch: number; readonly inactiveDays: number; readonly userLimitMicros: number },
): Promise<MatchFanoutCounts> {
  const res = await tx.execute<{
    enqueued: number;
    skipped_inactive: number;
    skipped_budget: number;
  }>(sql`
    SELECT enqueued, skipped_inactive, skipped_budget
      FROM app_match_fanout_v2(${Math.trunc(opts.batch)}::int, ${Math.trunc(opts.inactiveDays)}::int,
                            ${Math.trunc(opts.userLimitMicros)}::bigint)`);
  const row = res.rows[0];
  return {
    enqueued: row?.enqueued ?? 0,
    skippedInactive: row?.skipped_inactive ?? 0,
    skippedBudget: row?.skipped_budget ?? 0,
  };
}
