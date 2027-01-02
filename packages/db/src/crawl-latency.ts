/**
 * T-828 D4: the counts behind measures 3 and 4. One grouped upsert per batch, in key order so two workers
 * cannot deadlock, as the last statement a writer runs before its commit. A rolled-back batch counts nothing
 * and a retried one counts once. The threshold is applied here, when counting.
 */
import { sql } from 'drizzle-orm';
import { uuidArray } from './sql-arrays.js';
import type { Tx } from './tx.js';

/** First seen to searchable: within one hour counts as in time (measure 3). */
export const SEARCHABLE_WITHIN_HOURS = 1;
/** Removed to closed: the last listing that still had the posting to the close, within 36 hours (measure 4). */
export const CLOSED_WITHIN_HOURS = 36;

async function add(
  tx: Tx,
  kind: 'searchable' | 'closed',
  jobIds: readonly string[],
  startColumn: 'first_seen_at' | 'last_seen_at',
  withinHours: number,
): Promise<void> {
  if (jobIds.length === 0) return;
  const start = sql.raw(`j.${startColumn}`);
  await tx.execute(sql`
    INSERT INTO crawl_latency_hourly AS t (hour, ats, kind, within_n, over_n)
    SELECT date_trunc('hour', now()), COALESCE(b.ats, 'none'), ${kind},
           (count(*) FILTER (WHERE now() - ${start} <= make_interval(hours => ${withinHours})))::int,
           (count(*) FILTER (WHERE now() - ${start} > make_interval(hours => ${withinHours})))::int
      FROM jobs j LEFT JOIN company_boards b ON b.id = j.board_id
     WHERE j.id = ANY(${uuidArray(jobIds)}) AND ${start} IS NOT NULL
     GROUP BY 1, 2
     ORDER BY 1, 2
    ON CONFLICT (hour, ats, kind) DO UPDATE
      SET within_n = t.within_n + EXCLUDED.within_n, over_n = t.over_n + EXCLUDED.over_n`);
}

/** Jobs that got their first role in this transaction (and with it their search row). */
export const countSearchable = (tx: Tx, jobIds: readonly string[]): Promise<void> =>
  add(tx, 'searchable', jobIds, 'first_seen_at', SEARCHABLE_WITHIN_HOURS);

/** Jobs this transaction closed because their posting left the listing. */
export const countClosed = (tx: Tx, jobIds: readonly string[]): Promise<void> =>
  add(tx, 'closed', jobIds, 'last_seen_at', CLOSED_WITHIN_HOURS);
