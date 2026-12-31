/**
 * T-894 D7 (steps 1 to 5, for a loss): a board stops being confirmed. Run by a worker, for the
 * staff withdrawal and for the correction of D8. The board gets a company of its own, named by the
 * caller from the board's own data (D1), and its jobs follow it. In the same transaction:
 * - the board's jobs and every other job in their copy groups lose their fingerprint, so that no
 *   other company's job stays linked to one of these (the next dedupe pass groups them again; D3's
 *   filters decide who sees what until then);
 * - the vectors of the board's jobs are deleted (D3);
 * - the search rows whose primary posting is on this board are deleted (the next pass writes a row
 *   again for a role whose primary is on a confirmed board).
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export interface Withdrawal {
  /** The board's own company, named from the board (never from what a person typed). */
  readonly company: string;
  readonly normalizedName: string;
  /** Staff decided: `confirm_blocked_at` is set, and only staff can lift it. */
  readonly blockedByStaff: boolean;
}

export async function withdrawBoardConfirmation(
  tx: Tx,
  boardId: string,
  w: Withdrawal,
): Promise<'withdrawn' | 'missing'> {
  const locked = await tx.execute<{ id: string }>(sql`
    SELECT id FROM company_boards WHERE id = ${boardId} FOR UPDATE`);
  if (locked.rows[0] === undefined) return 'missing';
  // The copy groups are read before anything changes: the board's jobs, the originals they point
  // to, and every other copy of either.
  await tx.execute(sql`
    WITH mine AS (SELECT id, duplicate_of FROM jobs WHERE board_id = ${boardId}),
    ids AS (
      SELECT id FROM mine
      UNION SELECT duplicate_of FROM mine WHERE duplicate_of IS NOT NULL
      UNION SELECT j.id FROM jobs j
             WHERE j.duplicate_of IN (SELECT id FROM mine)
                OR j.duplicate_of IN (SELECT duplicate_of FROM mine WHERE duplicate_of IS NOT NULL))
    UPDATE jobs SET dedupe_fingerprint = NULL, duplicate_of = NULL, content_changed_at = now()
     WHERE id IN (SELECT id FROM ids)
       AND (board_id = ${boardId} OR description_text IS NOT NULL)`);
  const own = await tx.execute<{ id: string }>(sql`
    INSERT INTO companies (name, normalized_name) VALUES (${w.company}, ${w.normalizedName})
    RETURNING id`);
  const companyId = own.rows[0]?.id ?? null;
  await tx.execute(sql`
    UPDATE company_boards SET company_id = ${companyId}, confirmed_via = NULL, confirm_pending_at = NULL, confirm_company_id = NULL,
           confirm_blocked_at = CASE WHEN ${w.blockedByStaff} THEN now() ELSE confirm_blocked_at END
     WHERE id = ${boardId}`);
  await tx.execute(sql`UPDATE jobs SET company_id = ${companyId} WHERE board_id = ${boardId}`);
  await tx.execute(sql`
    DELETE FROM job_embeddings e USING jobs j WHERE j.id = e.job_id AND j.board_id = ${boardId}`);
  await tx.execute(sql`
    DELETE FROM job_search s USING jobs j WHERE j.id = s.primary_job_id AND j.board_id = ${boardId}`);
  return 'withdrawn';
}
