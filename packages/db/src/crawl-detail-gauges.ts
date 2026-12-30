/**
 * What operators see of the detail queue (docs/design/T-821.md D9), and the once-a-minute pass
 * that moves wanted details to the front (D5).
 *
 * The gauges count only rows that can be claimed: the board is not paused or retired and its host
 * is not held. A paused board's rows wait for a reason someone already knows, so they raise no
 * alarm here.
 */
import { sql } from 'drizzle-orm';
import { clockAt } from './crawl-hold.js';
import type { Tx } from './tx.js';

export interface DetailBacklog {
  readonly lane: string;
  readonly waiting: number;
  /** Seconds the oldest claimable row at the front (priority 0) has waited. */
  readonly oldestWantedAgeS: number;
  readonly oldestNewAgeS: number;
  readonly oldestSweepAgeS: number;
}

/** One row per lane that has claimable details waiting. */
export async function detailBacklog(tx: Tx, now?: Date | null): Promise<DetailBacklog[]> {
  const at = clockAt(now);
  const age = (filter: ReturnType<typeof sql>): ReturnType<typeof sql> =>
    sql`coalesce(extract(epoch FROM (${at} - min(q.queued_at) FILTER (WHERE ${filter}))), 0)::text`;
  const r = await tx.execute<{
    lane: string;
    waiting: string;
    wanted: string;
    fresh: string;
    sweep: string;
  }>(sql`
    SELECT q.crawl_lane AS lane, count(*)::text AS waiting,
      ${age(sql`q.priority = 0`)} AS wanted,
      ${age(sql`q.reason = 'new'`)} AS fresh,
      ${age(sql`q.reason = 'sweep'`)} AS sweep
    FROM posting_detail_queue q
    JOIN company_boards b ON b.id = q.board_id
    WHERE q.state = 'waiting' AND b.retired_at IS NULL
      AND (b.paused_until IS NULL OR b.paused_until <= ${at})
      AND NOT EXISTS (SELECT 1 FROM crawl_host_holds h
                       WHERE h.host_key = q.host_key AND h.until > ${at})
    GROUP BY q.crawl_lane`);
  const seconds = (v: string): number => Math.max(0, Math.floor(Number(v)));
  return r.rows.map((x) => ({
    lane: x.lane,
    waiting: Number(x.waiting),
    oldestWantedAgeS: seconds(x.wanted),
    oldestNewAgeS: seconds(x.fresh),
    oldestSweepAgeS: seconds(x.sweep),
  }));
}

/** The queue rows one pass looks at. */
export const DETAIL_PROMOTE_WINDOW = 1_000;

export interface DetailPromotion {
  readonly moved: number;
  /** Where the pass stopped; pass it to the next one. Null at the end of the queue. */
  readonly next: string | null;
}

/**
 * Moves waiting details that someone wants to the front: an application under way, or a title an
 * active profile targets. Runs as system scope `discovery`; the definer function
 * `app_promote_wanted_details` reads profiles and applications and answers with a count.
 *
 * One pass looks at the next `DETAIL_PROMOTE_WINDOW` rows after `after`, in job id order, so it
 * costs the same however long the queue is (crawl-detail-cost.int.test.ts); the caller keeps
 * `next` and walks the queue round and round, one window a minute.
 */
export async function promoteWantedDetails(
  tx: Tx,
  after: string | null = null,
): Promise<DetailPromotion> {
  const r = await tx.execute<{ moved: number; next_after: string | null }>(
    sql`SELECT moved, next_after
          FROM app_promote_wanted_details(${after}::uuid, ${DETAIL_PROMOTE_WINDOW})`,
  );
  const row = r.rows[0];
  return { moved: row?.moved ?? 0, next: row?.next_after ?? null };
}
