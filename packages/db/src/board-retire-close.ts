/**
 * T-828 D7 step 2: closing the jobs of a board an operator retired. Step 1 (the retire function) made
 * the boards that may list the same postings read in full, and each posting they list became theirs
 * (D8). What the retired board still owns is what nobody took, and is closed here: once every such
 * sibling board (same system and company, or one with postings stored elsewhere) has read after the retirement, or 24 hours have passed (a sibling that cannot be
 * read is not waited for longer). 500 jobs a transaction, never counted in the closed-within-36-hours
 * measure (D4: a retirement is a decision, not a removal the site made). The jobs of an application
 * then go to `needs_you` through the closed-jobs step, as for any closed job.
 */
import { sql } from 'drizzle-orm';
import { handOverToCopies } from './board-retire.js';
import { dropUnreadDetails } from './crawl-detail.js';
import type { Tx } from './tx.js';

const BATCH = 500;
const WAIT_HOURS = 24;

/** A retired board whose siblings have all been read since the retirement, or whose wait is over. */
const READY = sql`b.retired_by = 'operator' AND b.retired_at IS NOT NULL
  AND (b.retired_at < now() - make_interval(hours => ${WAIT_HOURS})
       OR NOT EXISTS (
         SELECT 1 FROM company_boards o
          WHERE o.id <> b.id AND o.retired_at IS NULL AND o.ats = b.ats
            AND ((b.company_id IS NOT NULL AND o.company_id = b.company_id) OR o.elsewhere_count > 0)
            AND (o.read_ok_at IS NULL OR o.read_ok_at < b.retired_at)))`;

interface RetiredClose {
  readonly boards: number;
  readonly closed: number;
}

/** One batch for up to five ready boards; call again until `closed` is 0. */
export async function closeRetiredBoardJobs(tx: Tx): Promise<RetiredClose> {
  const boards = await tx.execute<{ id: string }>(sql`
    SELECT b.id FROM company_boards b
     WHERE ${READY} AND EXISTS (SELECT 1 FROM jobs j WHERE j.board_id = b.id AND j.closed_at IS NULL)
     ORDER BY b.retired_at LIMIT 5`);
  let closed = 0;
  for (const { id } of boards.rows) {
    // A posting whose copy a live, confirmed board lists stays visible through that copy (#884 D8).
    await handOverToCopies(tx, id);
    const r = await tx.execute<{ id: string }>(sql`
      UPDATE jobs SET closed_at = now(), closed_reason = 'board_retired'
       WHERE id IN (SELECT id FROM jobs WHERE board_id = ${id} AND closed_at IS NULL LIMIT ${BATCH})
      RETURNING id`);
    await dropUnreadDetails(
      tx,
      r.rows.map((x) => x.id),
    );
    closed += r.rows.length;
  }
  return { boards: boards.rows.length, closed };
}
