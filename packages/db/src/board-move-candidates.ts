/**
 * T-971 meets T-829 part 2: `board_proposals` is a record of where a retired board's employer may
 * have moved, and nothing more. The source checker is the only thing that turns one into a board:
 * it reads the open proposals, checks each like any other candidate, and writes the outcome back
 * (`accepted` or `dismissed`). An accepted proposal gives the new board no company: the board
 * enters unconfirmed (T-894). Call inside withSystemTx(scope 'discovery').
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export interface OpenBoardProposal {
  readonly id: string;
  readonly ats: string;
  readonly slug: string;
  /** The domain of the retired board's company, as a hint for the checker's fifth step. */
  readonly domain: string | null;
}

/** Open proposals, oldest first. */
export async function openBoardProposals(tx: Tx, limit: number): Promise<OpenBoardProposal[]> {
  const r = await tx.execute<{ id: string; ats: string; slug: string; domain: string | null }>(sql`
    SELECT p.id, p.ats, p.slug, c.domain
      FROM board_proposals p LEFT JOIN companies c ON c.id = p.company_id
     WHERE p.status = 'open'
     ORDER BY p.created_at, p.id LIMIT ${limit}`);
  return r.rows.map((x) => ({ id: x.id, ats: x.ats, slug: x.slug, domain: x.domain }));
}

/** Proposals whose address is not one a board can have: closed without a check. */
export async function dismissBoardProposals(tx: Tx, ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    await tx.execute(sql`
      UPDATE board_proposals SET status = 'dismissed', updated_at = now()
       WHERE id = ${id} AND status = 'open'`);
  }
}

/**
 * Writes the checker's decisions back: an open proposal whose board now exists is `accepted`; one
 * whose candidate was turned down is `dismissed`. A candidate that ended as a duplicate is turned
 * down too: the proposal asked for a new board, and the listing is one we have already (the same
 * jobs under a live board's other address, or the same key on a retired board). Every decided
 * candidate closes its proposal, so none keeps a place among the open ones; a candidate still
 * waiting leaves it open. An accepted candidate with no live board is one whose board was retired
 * since: the move was tried and is over, so that proposal is turned down as well.
 */
export async function settleBoardProposals(
  tx: Tx,
): Promise<{ readonly accepted: number; readonly dismissed: number }> {
  const r = await tx.execute<{ status: string }>(sql`
    WITH decided AS (
      SELECT p.id,
             CASE WHEN EXISTS (SELECT 1 FROM company_boards b
                                WHERE b.source_key = app_source_key(p.ats, p.slug, NULL)
                                  AND b.retired_at IS NULL) THEN 'accepted'
                  WHEN EXISTS (SELECT 1 FROM source_candidates s
                                WHERE s.source_key = app_source_key(p.ats, p.slug, NULL)
                                  AND s.status IN ('rejected', 'duplicate', 'accepted')) THEN 'dismissed'
             END AS status
        FROM board_proposals p WHERE p.status = 'open')
    UPDATE board_proposals p SET status = d.status, updated_at = now()
      FROM decided d WHERE d.id = p.id AND d.status IS NOT NULL
    RETURNING p.status`);
  const accepted = r.rows.filter((x) => x.status === 'accepted').length;
  return { accepted, dismissed: r.rows.length - accepted };
}
