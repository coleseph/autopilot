/**
 * Retiring a board that is gone (T-829). A read that finds the board answering 404 or 410 (the
 * crawl's own, or the health pass's probe) counts in `gone_count`; the board is retired when three
 * such reads in a row span at least three days, and only while its hiring system still answers other
 * boards (a host outage, or one that answers 404 to everything, retires nothing). Retiring closes
 * the board's open jobs with the reason `board_gone`; a job with an open copy on a live, confirmed
 * board is first handed over to the newest such copy, so the posting people see still has a working
 * apply address.
 * A transient error never counts as gone: it is not a 404.
 */
import type { CrawlFailReason } from '@autopilot/contracts';
import { sql } from 'drizzle-orm';
import { dropUnreadDetails } from './crawl-detail.js';
import type { clockAt } from './crawl-hold.js';
import type { ListingNamed } from './crawl-runs.js';
import { CLOSE_AFTER_HOURS } from './job-closure.js';
import type { Tx } from './tx.js';

export const GONE_READS = 3;
const GONE_DAYS = 3;
/** Health probes that fail without a 404, in a row, before a board is retired as unreadable. */
export const RETIRE_AFTER_ERRORS = 20;

/** SET fragment for a read that found the board gone. */
export const GONE_READ_SET = sql`health = 'gone', failure_count = failure_count + 1,
  gone_count = gone_count + 1, gone_first_at = coalesce(gone_first_at, now())`;

/** SET fragment for a clean read: the board is back, so every count and the retirement go. */
export const CLEAN_READ_SET = sql`gone_count = 0, gone_first_at = NULL,
  retired_at = CASE WHEN retired_by = 'operator' THEN retired_at END,
  retired_reason = CASE WHEN retired_by = 'operator' THEN retired_reason END,
  retired_by = CASE WHEN retired_by = 'operator' THEN retired_by END`;

/** T-828 D2: a listing was read, so the board was last read well now and nothing is failing. */
export const READ_OK_SET = (at: ReturnType<typeof clockAt>, l?: ListingNamed) =>
  sql`read_ok_at = ${at}, fail_reason = NULL, failing_since = NULL${listingSet(l)}`;

/** T-828 D2: an `ok` check keeps what its listing named; an unchanged answer leaves it. */
const listingSet = (l: ListingNamed | undefined) =>
  l === undefined
    ? sql``
    : sql`, listed_count = ${l.listed}, elsewhere_count = ${l.elsewhere}, listing_complete = ${l.complete}`;

/**
 * T-828 D3 (4): a run that marked a posting missing asks for a second look after 6 to 6.6 hours, so
 * a removal is closed within the 36 hours the measure promises. Not under 6: an earlier look closes
 * nothing. It is one more argument to the `least()` of the next due time, so it only ever brings
 * the board forward.
 */
export const secondLook = (l: ListingNamed | undefined, at: ReturnType<typeof clockAt>) =>
  l === undefined || l.markedMissing === 0
    ? sql``
    : sql`, ${at} + make_interval(secs => ${CLOSE_AFTER_HOURS * 3600}::float8 * (1 + random() * 0.1))`;

/**
 * The SET of a check that failed, T-828 D2: it names its reason, and the first failure of a run
 * stamps `failing_since`. A 404 or 410 (`gone`) also counts towards retiring the board (T-829), and
 * the board then waits for the health pass; any other failure goes back to the backoff rule.
 */
export const failedSet = (
  check: { readonly status: 'unsupported' | 'failed' | 'gone'; readonly reason?: CrawlFailReason },
  at: ReturnType<typeof clockAt>,
) => {
  const reason =
    check.status === 'gone'
      ? 'board_not_found'
      : check.status === 'unsupported'
        ? 'no_connector'
        : (check.reason ?? 'unexpected');
  const fail = sql`fail_reason = ${reason}, failing_since = coalesce(failing_since, ${at})`;
  if (check.status === 'gone') return sql`${GONE_READ_SET}, due_at = NULL, ${fail}`;
  const health = check.status === 'failed' ? sql`'failing'` : sql`'unsupported'`;
  return sql`health = ${health}, failure_count = failure_count + 1, due_at = NULL, ${fail}`;
};

export interface RetireResult {
  readonly retired: boolean;
  readonly closed: number;
  /** Jobs whose copy on a live board took over as the original. */
  readonly promoted: number;
  /** Open jobs left on the retired board; always 0. */
  readonly kept: number;
}

const NOT_RETIRED: RetireResult = { retired: false, closed: 0, promoted: 0, kept: 0 };

/** True condition (SQL over the board aliased `b`): another board of the system read fine today. */
const HOST_ANSWERS = sql`EXISTS (
  SELECT 1 FROM company_boards o
   WHERE o.ats = b.ats AND o.id <> b.id AND o.retired_at IS NULL AND o.health = 'ok'
     AND o.last_checked_at > now() - interval '1 day')`;

/**
 * Call in the transaction that recorded a gone read (`kind` 'gone') or a failed probe ('errors').
 * Retires the board when its rule says so, and closes its jobs in the same transaction.
 */
export async function settleRetirement(
  tx: Tx,
  boardId: string,
  kind: 'gone' | 'errors',
): Promise<RetireResult> {
  const due =
    kind === 'gone'
      ? sql`b.gone_count >= ${GONE_READS} AND b.gone_first_at <= now() - make_interval(days => ${GONE_DAYS})`
      : sql`b.failure_count >= ${RETIRE_AFTER_ERRORS}`;
  const r = await tx.execute(sql`UPDATE company_boards b
    SET retired_at = now(), retired_reason = ${kind}, retired_by = 'health'
    WHERE b.id = ${boardId} AND b.retired_at IS NULL AND ${due} AND ${HOST_ANSWERS}`);
  if ((r.rowCount ?? 0) === 0) return NOT_RETIRED;
  const closed = await closeGoneJobs(tx, boardId);
  return { retired: true, ...closed };
}

/**
 * Hands each open job whose copy a live, confirmed board still lists over to that copy (#884 D8):
 * the newest such copy becomes the original (no `duplicate_of`, no fingerprint, a fresh
 * `content_changed_at`), the other copies point at it, and only then is the dead board's job closed,
 * so people see the posting whose apply address still works. A copy on an unconfirmed or retired
 * board does not count (#884 condition 1).
 */
export async function handOverToCopies(tx: Tx, boardId: string): Promise<number> {
  const picked = await tx.execute<{ copy_id: string; orig: string }>(sql`
    SELECT DISTINCT ON (c.duplicate_of) c.id AS copy_id, c.duplicate_of AS orig
      FROM jobs c
      JOIN jobs j ON j.id = c.duplicate_of
      JOIN company_boards cb ON cb.id = c.board_id
     WHERE j.board_id = ${boardId} AND j.closed_at IS NULL
       AND c.closed_at IS NULL AND c.board_id <> ${boardId}
       AND cb.retired_at IS NULL AND cb.confirmed_via IS NOT NULL
     ORDER BY c.duplicate_of, c.first_seen_at DESC NULLS LAST, c.id DESC`);
  for (const { copy_id, orig } of picked.rows) {
    await tx.execute(sql`UPDATE jobs SET duplicate_of = NULL, dedupe_fingerprint = NULL,
        content_changed_at = now() WHERE id = ${copy_id}`);
    await tx.execute(sql`UPDATE jobs SET duplicate_of = ${copy_id}
        WHERE duplicate_of = ${orig} AND id <> ${copy_id}`);
  }
  return picked.rows.length;
}

async function closeGoneJobs(
  tx: Tx,
  boardId: string,
): Promise<{ closed: number; promoted: number; kept: number }> {
  const promoted = await handOverToCopies(tx, boardId);
  const closed = await tx.execute<{ id: string }>(sql`
    UPDATE jobs SET closed_at = now(), closed_reason = 'board_gone'
    WHERE board_id = ${boardId} AND closed_at IS NULL
    RETURNING id`);
  await dropUnreadDetails(
    tx,
    closed.rows.map((x) => x.id),
  );
  const kept = await tx.execute<{ n: string }>(sql`
    SELECT count(*)::text AS n FROM jobs WHERE board_id = ${boardId} AND closed_at IS NULL`);
  return { closed: closed.rows.length, promoted, kept: Number(kept.rows[0]?.n ?? 0) };
}
