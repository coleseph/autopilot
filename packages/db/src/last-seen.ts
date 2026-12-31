/**
 * T-826: when a posting was last on its site, without a write per posting and refresh.
 *
 * A complete listing names every posting of its board, so a posting on it was seen when the board
 * was: `company_boards.listed_at` is that one mark. A job carries its own mark (`jobs.last_seen_at`)
 * only for what the board's cannot say: when it was stored or changed, and, for a job that went
 * missing or closed, the last time it was still there.
 *
 * Anything shown to a person or compared by time reads `lastSeenJ`. The work queues order by the
 * job's own mark on purpose: it is indexed, and it puts new and changed postings first.
 */
import { sql, type SQL } from 'drizzle-orm';
import type { Tx } from './tx.js';

/** SQL over a `jobs` row aliased `j` and its board aliased `b` (LEFT JOIN on `j.board_id`). */
export const lastSeenJ: SQL = sql.raw(
  `(CASE WHEN j.closed_at IS NULL AND j.missing_count = 0
         THEN greatest(j.last_seen_at, b.listed_at) ELSE j.last_seen_at END)`,
);

/** The board's mark after a complete listing: every posting it named was seen now. */
export async function markBoardListed(tx: Tx, boardId: string): Promise<void> {
  await tx.execute(sql`UPDATE company_boards SET listed_at = now(), listing_held_at = NULL
    WHERE id = ${boardId}`);
}

/**
 * After a listing that was cut short, empty or held (a mass close), the board can no longer speak for its postings: its
 * mark is written onto the open jobs it stood for, once, and cleared. Until the next complete
 * listing each posting is marked on its own again.
 */
export async function clearBoardListed(tx: Tx, boardId: string): Promise<void> {
  const r = await tx.execute<{ listed_at: string }>(sql`
    SELECT listed_at::text FROM company_boards WHERE id = ${boardId} AND listed_at IS NOT NULL`);
  const listedAt = r.rows[0]?.listed_at;
  if (listedAt === undefined) return;
  await tx.execute(sql`UPDATE jobs SET last_seen_at = ${listedAt}::timestamptz
    WHERE board_id = ${boardId} AND closed_at IS NULL AND missing_count = 0
      AND (last_seen_at IS NULL OR last_seen_at < ${listedAt}::timestamptz)`);
  await tx.execute(sql`UPDATE company_boards SET listed_at = NULL WHERE id = ${boardId}`);
}
