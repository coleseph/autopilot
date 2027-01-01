/**
 * T-821 D5: a person who looks at jobs whose forms are still being read moves them to the front of
 * the detail queue, within a limit per view and a limit per person and window.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

/** At most this many postings move to the front of the detail queue per queue view (T-821 D5). */
export const DETAIL_REQUESTS_PER_VIEW = 20;
/**
 * At most this many postings one person moves to the front in one window, however many views they
 * open (T-821 D5; W3's condition on #855): five full views an hour. Without it one person could
 * put every posting they match at the front, and "wanted" would stop meaning anything.
 */
export const DETAIL_REQUESTS_PER_WINDOW = 100;
export const DETAIL_REQUEST_WINDOW_MINUTES = 60;

/**
 * Locks the person's count row (two views of one person wait for each other here, and on nothing
 * of the crawl), starts the count again when the window has passed, and answers how many the
 * person has moved in the window.
 */
async function lockDetailRequestCount(tx: Tx): Promise<number> {
  const res = await tx.execute<{ moved: number }>(sql`
    INSERT INTO detail_request_windows AS w (user_id, window_start, moved)
    VALUES (app_current_user_id(), now(), 0)
    ON CONFLICT (user_id) DO UPDATE
      SET moved = CASE WHEN w.window_start <= now() - make_interval(mins => ${DETAIL_REQUEST_WINDOW_MINUTES})
                       THEN 0 ELSE w.moved END,
          window_start = CASE WHEN w.window_start <= now() - make_interval(mins => ${DETAIL_REQUEST_WINDOW_MINUTES})
                              THEN now() ELSE w.window_start END
    RETURNING moved`);
  return res.rows[0]?.moved ?? DETAIL_REQUESTS_PER_WINDOW;
}

const uuidArray = (ids: readonly string[]) =>
  sql`ARRAY[${sql.join(
    ids.map((i) => sql`${i}::uuid`),
    sql`, `,
  )}]`;

/**
 * T-821: asks the crawl to read these jobs' forms first. Runs in the user's transaction; the
 * definer function acts only on jobs this user has a match for. `jobIds` come best first: when
 * only part of them still fits the person's window, the first ones go. Returns how many rows moved.
 */
export async function requestPostingDetails(tx: Tx, jobIds: readonly string[]): Promise<number> {
  const asked = [...new Set(jobIds.slice(0, DETAIL_REQUESTS_PER_VIEW))];
  if (asked.length === 0) return 0;
  // Only rows that can still move count: an ordinary view of a read queue writes nothing.
  const waiting = await tx.execute<{ job_id: string }>(sql`
    SELECT q.job_id FROM posting_detail_queue q
     WHERE q.job_id = ANY(${uuidArray(asked)}) AND q.state = 'waiting' AND q.priority > 0`);
  const movable = new Set(waiting.rows.map((r) => r.job_id));
  const wanted = asked.filter((id) => movable.has(id));
  if (wanted.length === 0) return 0;
  const room = DETAIL_REQUESTS_PER_WINDOW - (await lockDetailRequestCount(tx));
  if (room <= 0) return 0;
  // In id order, as every writer of the queue locks its rows: two views never wait on each other.
  const ids = wanted.slice(0, room).sort();
  const res = await tx.execute<{ moved: boolean }>(sql`
    SELECT app_request_posting_detail(x.id) AS moved FROM unnest(${uuidArray(ids)}) AS x(id)`);
  const moved = res.rows.filter((r) => r.moved).length;
  if (moved > 0)
    await tx.execute(sql`
      UPDATE detail_request_windows SET moved = moved + ${moved}
       WHERE user_id = app_current_user_id()`);
  return moved;
}
