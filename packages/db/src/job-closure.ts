/**
 * Closing postings that leave a board (T-706). Call `reconcileBoardListing` in the same transaction
 * as the upserts of one successful, complete listing, so `now()` is the listing's own timestamp and
 * every job it saw has `last_seen_at = now()` (and `missing_count = 0`, reset by the upsert).
 *
 * The rule, so that a bad listing can never mass-close a board:
 * - a job absent from a listing is marked missing the first time (`first_missing_at = now()`);
 * - it closes only when it is absent again at least `CLOSE_AFTER_HOURS` after that first absence;
 * - a listing that would close more than `MAX_CLOSE_SHARE` of the board's open jobs closes none and
 *   flags the board (`listing_held_at`) for the health pass;
 * - the caller never calls it for a failed, blocked, not-modified or empty listing (an empty list is
 *   indistinguishable from an outage).
 * A job that reappears is reopened by `upsertDiscoveredJobs`.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export const CLOSE_AFTER_HOURS = 6;
export const MAX_CLOSE_SHARE = 0.5;

export interface ListingReconciliation {
  /** Jobs closed by this listing, for the follow-up on applications that point at them. */
  readonly closedJobIds: readonly string[];
  /** Jobs marked missing for the first time. */
  readonly markedMissing: number;
  /** True when the listing would have closed too many jobs and nothing was changed. */
  readonly held: boolean;
}

export async function reconcileBoardListing(
  tx: Tx,
  boardId: string,
): Promise<ListingReconciliation> {
  const open = await tx.execute<{
    id: string;
    missing: boolean;
    counting: boolean;
    due: boolean;
  }>(sql`
    SELECT j.id, (j.missing_count >= 1) AS counting,
           (j.last_seen_at < now()) AS missing,
           (j.last_seen_at < now() AND j.missing_count >= 1
             AND j.first_missing_at <= now() - make_interval(hours => ${CLOSE_AFTER_HOURS})) AS due
    FROM jobs j
    WHERE j.board_id = ${boardId} AND j.closed_at IS NULL
    FOR UPDATE`);
  const rows = open.rows;
  const total = rows.length;
  const due = rows.filter((r) => r.due).map((r) => r.id);
  if (due.length > total * MAX_CLOSE_SHARE) {
    await tx.execute(sql`UPDATE company_boards SET listing_held_at = now() WHERE id = ${boardId}`);
    return { closedJobIds: [], markedMissing: 0, held: true };
  }
  const toMark = rows.filter((r) => r.missing && !r.counting);
  if (due.length > 0)
    await tx.execute(sql`UPDATE jobs SET closed_at = now()
      WHERE id IN (${sql.join(
        due.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`);
  // Only jobs with no absence on record start counting; one already counting waits for its six hours.
  if (toMark.length > 0)
    await tx.execute(sql`UPDATE jobs SET missing_count = 1, first_missing_at = now()
      WHERE id IN (${sql.join(
        toMark.map((r) => sql`${r.id}::uuid`),
        sql`, `,
      )})`);
  await tx.execute(sql`UPDATE company_boards SET listing_held_at = NULL WHERE id = ${boardId}`);
  return {
    closedJobIds: due,
    markedMissing: toMark.length,
    held: false,
  };
}
