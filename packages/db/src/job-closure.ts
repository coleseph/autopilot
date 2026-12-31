/**
 * Closing postings that leave a board (T-706). Call `reconcileBoardListing` in the same transaction
 * as the upserts of one successful, complete listing, after them, with every posting the listing
 * named. A job it names that was counting absences was reset by the upsert or `markPostingsSeen`.
 *
 * The rule, so that a bad listing can never mass-close a board:
 * - a job absent from a listing is marked missing the first time (`first_missing_at = now()`);
 * - it closes only when it is absent again at least `CLOSE_AFTER_HOURS` after that first absence;
 * - a listing that would close more than `max(MIN_MASS_CLOSE, MAX_CLOSE_SHARE * open jobs)` closes
 *   none and flags the board (`listing_held_at`, set once and kept) for the health pass; a later
 *   complete listing at least `CLOSE_AFTER_HOURS` after the flag that still makes the same jobs due
 *   confirms the mass close and applies it, while a normal listing clears the flag;
 * - the caller never calls it for a failed, blocked, not-modified or empty listing (an empty list is
 *   indistinguishable from an outage).
 * A job that reappears is reopened by `upsertDiscoveredJobs`.
 */
import { countClosed } from './crawl-latency.js';
import { sql } from 'drizzle-orm';
import { holdMissingDetails } from './crawl-detail.js';
import { jsonRows } from './json-rows.js';
import { clearBoardListed, markBoardListed } from './last-seen.js';
import { companyMoveColumns, moveDetailRows, takeOverColumns } from './board-owner.js';
import { textArray, uuidArray } from './sql-arrays.js';
import type { Tx } from './tx.js';

export const CLOSE_AFTER_HOURS = 6;
export const MAX_CLOSE_SHARE = 0.5;
/** A listing may always close this many jobs, so small boards and boards that empty out can close. */
export const MIN_MASS_CLOSE = 5;

export interface ListingReconciliation {
  /** Jobs closed by this listing, for the follow-up on applications that point at them. */
  readonly closedJobIds: readonly string[];
  /** Jobs marked missing for the first time. */
  readonly markedMissing: number;
  /** True when the listing would have closed too many jobs and nothing was changed. */
  readonly held: boolean;
  /** True when a held mass close was confirmed by this listing and applied (log `board.mass_close_confirmed`). */
  readonly massCloseConfirmed: boolean;
}

/** The postings of one source a listing named, read or not (a set-aside one is on the site too). */
export interface ListedPostings {
  readonly sourceId: string;
  readonly externalIds: readonly string[];
}

export async function reconcileBoardListing(
  tx: Tx,
  boardId: string,
  listed: readonly ListedPostings[],
): Promise<ListingReconciliation> {
  // T-826: no lock and no write for a job that is still listed. Each UPDATE below repeats the
  // condition it was chosen by, so a job another board's listing just saw is left alone.
  const open = await tx.execute<{ id: string; counting: boolean; due: boolean; listed: boolean }>(
    sql`
    WITH named AS (
      SELECT (l.source_id)::uuid AS source_id, x.external_id
        FROM jsonb_to_recordset(${jsonRows(
          listed.map((l) => ({ source_id: l.sourceId, external_ids: [...new Set(l.externalIds)] })),
        )}::jsonb) AS l(source_id text, external_ids jsonb),
             jsonb_array_elements_text(l.external_ids) AS x(external_id))
    SELECT j.id, (j.missing_count >= 1) AS counting, (n.external_id IS NOT NULL) AS listed,
           (n.external_id IS NULL AND j.missing_count >= 1
             AND j.first_missing_at <= now() - make_interval(hours => ${CLOSE_AFTER_HOURS})) AS due
      FROM jobs j
      LEFT JOIN named n ON n.source_id = j.source_id AND n.external_id = j.external_id
     WHERE j.board_id = ${boardId} AND j.closed_at IS NULL
     ORDER BY j.id`,
  );
  const rows = open.rows;
  const total = rows.length;
  const due = rows.filter((r) => r.due).map((r) => r.id);
  let massCloseConfirmed = false;
  if (due.length > Math.max(MIN_MASS_CLOSE, total * MAX_CLOSE_SHARE)) {
    const confirmed = await tx.execute<{ ok: boolean }>(sql`
      SELECT (listing_held_at IS NOT NULL
              AND listing_held_at <= now() - make_interval(hours => ${CLOSE_AFTER_HOURS})) AS ok
      FROM company_boards WHERE id = ${boardId}`);
    if (!confirmed.rows[0]?.ok) {
      await tx.execute(sql`UPDATE company_boards
        SET listing_held_at = COALESCE(listing_held_at, now()) WHERE id = ${boardId}`);
      await markHeldListing(
        tx,
        boardId,
        rows.filter((r) => r.listed).map((r) => r.id),
      );
      return { closedJobIds: [], markedMissing: 0, held: true, massCloseConfirmed: false };
    }
    massCloseConfirmed = true;
  }
  const closed = await closeMissing(tx, due);
  await countClosed(tx, closed);
  const marked = await markMissing(
    tx,
    rows.filter((r) => !r.listed && !r.counting).map((r) => r.id),
  );
  // T-821 D4: no detail is asked for a job that may have closed, and none is kept for a closed one.
  await holdMissingDetails(tx, { missingJobIds: marked, closedJobIds: closed });
  await markBoardListed(tx, boardId);
  return { closedJobIds: closed, markedMissing: marked.length, held: false, massCloseConfirmed };
}

/**
 * T-826: a held listing starts no absence, so the board's mark must not speak for the jobs it left
 * out: the mark goes back to the jobs, and the ones this listing named are marked on their own.
 */
async function markHeldListing(tx: Tx, boardId: string, named: readonly string[]): Promise<void> {
  await clearBoardListed(tx, boardId);
  if (named.length === 0) return;
  await tx.execute(sql`UPDATE jobs SET last_seen_at = now() WHERE id = ANY(${uuidArray(named)})`);
}

async function closeMissing(tx: Tx, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const r = await tx.execute<{ id: string }>(sql`UPDATE jobs SET closed_at = now()
    WHERE id = ANY(${uuidArray(ids)}) AND closed_at IS NULL AND missing_count >= 1
      AND first_missing_at <= now() - make_interval(hours => ${CLOSE_AFTER_HOURS})
    RETURNING id`);
  return r.rows.map((x) => x.id);
}

/**
 * Only jobs with no absence on record start counting; one already counting waits for its six hours.
 * The job takes over the board's mark as its own: the last listing that still had it.
 */
async function markMissing(tx: Tx, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const r = await tx.execute<{ id: string }>(sql`
    UPDATE jobs j SET missing_count = 1, first_missing_at = now(),
           last_seen_at = greatest(j.last_seen_at, b.listed_at)
      FROM company_boards b
     WHERE b.id = j.board_id AND j.id = ANY(${uuidArray(ids)})
       AND j.closed_at IS NULL AND j.missing_count = 0
    RETURNING j.id`);
  return r.rows.map((x) => x.id);
}

/**
 * T-822: postings a listing names but that could not be read (set aside) still count as present.
 * Call it in the listing's transaction, before `reconcileBoardListing`. Only an open job is
 * touched: it is seen now and stops counting absences, and its content, hashes and enrichment state
 * stay as they are. A closed job is not reopened by a posting we could not read. Returns the rows
 * touched.
 */
export async function markListedPresent(
  tx: Tx,
  input: {
    readonly sourceId: string;
    /** The board that was listed. */
    readonly boardId: string;
    readonly externalIds: readonly string[];
    /** The listing was cut short, so the board has no mark and each job keeps its own (T-826). */
    readonly touch?: boolean | undefined;
  },
): Promise<number> {
  if (input.externalIds.length === 0) return 0;
  const r = await tx.execute(sql`
    UPDATE jobs SET ${takeOverColumns('jobs', input.boardId)},
           ${companyMoveColumns('jobs', input.boardId)},
           last_seen_at = now(), missing_count = 0, first_missing_at = NULL
    WHERE source_id = ${input.sourceId} AND closed_at IS NULL
      AND external_id = ANY(${textArray(input.externalIds)})
      AND (${input.touch === true} OR missing_count > 0
           OR board_id IS DISTINCT FROM ${input.boardId}::uuid)`);
  await moveDetailRows(tx, {
    sourceId: input.sourceId,
    boardId: input.boardId,
    externalIds: input.externalIds,
  });
  return r.rowCount ?? 0;
}

export interface ClosedJobApplication {
  readonly userId: string;
  readonly applicationId: string;
}

/**
 * Applications of any user that are still before submission and whose job has closed (scope
 * `job_closure`, migration 0049). Oldest closure first; ids only.
 */
export async function listClosedJobApplications(
  tx: Tx,
  limit: number,
): Promise<ClosedJobApplication[]> {
  const res = await tx.execute<{ user_id: string; application_id: string }>(
    sql`SELECT user_id, application_id FROM app_closed_job_applications(${Math.trunc(limit)})`,
  );
  return res.rows.map((r) => ({ userId: r.user_id, applicationId: r.application_id }));
}
