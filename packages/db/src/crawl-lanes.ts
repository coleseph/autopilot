/**
 * What the crawl's lane loops ask the database besides a claim (T-950 §D2, D6): when the next board
 * of a lane comes due, how far behind each lane is, and the wake-up for a board that is due now.
 */
import { sql } from 'drizzle-orm';
import { BOARD_BACKOFF_MAX_SECONDS, BOARD_REFRESH_SECONDS, clockAt } from './discovery.js';
import { CRAWL_CHANNEL } from './outbox-listen.js';
import type { Tx } from './tx.js';

/** `NOTIFY crawl_due` (no payload): sent when the transaction commits, so a lane loop looks now. */
export async function notifyCrawlDue(tx: Tx): Promise<void> {
  await tx.execute(sql`SELECT pg_notify(${CRAWL_CHANNEL}, '')`);
}

/**
 * The time a board of the lane next comes due (never before a pause ends, a lease runs out or its
 * host's hold ends), or null when the lane has none. A loop with nothing to claim sleeps until
 * then, at most 30 seconds.
 *
 * T-821: the host's hold counts. Without it a lane whose due boards all sat on a held host (a
 * hiring system at its hourly cap) read "due now" on every look and polled four times a second
 * from every slot for as long as the hold lasted.
 */
export async function nextDueAt(tx: Tx, lane: string, now?: Date | null): Promise<Date | null> {
  const at = clockAt(now);
  const r = await tx.execute<{ at: Date | string | null }>(sql`
    SELECT min(greatest(
      CASE WHEN lease_until IS NOT NULL THEN lease_until
           WHEN due_at IS NOT NULL THEN due_at
           ELSE coalesce(last_checked_at, ${at} - interval '1 day') + make_interval(secs =>
                  least(${BOARD_REFRESH_SECONDS} * power(2, least(failure_count, 16)),
                        ${BOARD_BACKOFF_MAX_SECONDS})) END,
      coalesce(paused_until, '-infinity'::timestamptz),
      coalesce(h.until, '-infinity'::timestamptz))) AS at
    FROM company_boards b
    LEFT JOIN crawl_host_holds h ON h.host_key = b.host_key AND h.until > ${at}
    WHERE b.retired_at IS NULL AND b.crawl_lane = ${lane}`);
  const v = r.rows[0]?.at;
  return v === null || v === undefined ? null : new Date(v);
}

export interface LaneBacklog {
  readonly lane: string;
  /** Boards due now and not leased. */
  readonly due: number;
  /** Seconds since the oldest due board came due; 0 with none. */
  readonly oldestDueAgeS: number;
}

/** `crawl.lane.due_backlog` and `crawl.lane.oldest_due_age_s`, one row per lane that has boards. */
export async function laneBacklog(tx: Tx, now?: Date | null): Promise<LaneBacklog[]> {
  const at = clockAt(now);
  const r = await tx.execute<{ lane: string; due: string; age: string }>(sql`
    WITH t AS (
      SELECT crawl_lane AS lane,
        CASE WHEN due_at IS NOT NULL THEN due_at
             WHEN last_checked_at IS NULL THEN least(created_at, ${at})
             ELSE last_checked_at + make_interval(secs =>
                    least(${BOARD_REFRESH_SECONDS} * power(2, least(failure_count, 16)),
                          ${BOARD_BACKOFF_MAX_SECONDS})) END AS due
      FROM company_boards
      WHERE retired_at IS NULL AND crawl_lane IS NOT NULL
        AND (lease_until IS NULL OR lease_until <= ${at})
        AND (paused_until IS NULL OR paused_until <= ${at}))
    SELECT lane,
      count(*) FILTER (WHERE due <= ${at})::text AS due,
      coalesce(extract(epoch FROM (${at} - min(due) FILTER (WHERE due <= ${at}))), 0)::text AS age
    FROM t GROUP BY lane`);
  return r.rows.map((x) => ({
    lane: x.lane,
    due: Number(x.due),
    oldestDueAgeS: Math.max(0, Math.floor(Number(x.age))),
  }));
}

export interface PausedHost {
  readonly hostKey: string;
  /** Active boards that share the host and are paused now. */
  readonly paused: number;
}

/**
 * The host with the most paused boards, or null when none is paused (T-950 part 4): one host
 * refusing fifty boards is a bot check or a robots rule that needs a person (the ticket alarm).
 */
export async function mostPausedHost(tx: Tx, now?: Date | null): Promise<PausedHost | null> {
  const at = clockAt(now);
  const r = await tx.execute<{ host_key: string; n: string }>(sql`
    SELECT host_key, count(*)::text AS n FROM company_boards
    WHERE retired_at IS NULL AND host_key IS NOT NULL AND paused_until > ${at}
    GROUP BY host_key ORDER BY count(*) DESC, host_key LIMIT 1`);
  const row = r.rows[0];
  return row === undefined ? null : { hostKey: row.host_key, paused: Number(row.n) };
}
