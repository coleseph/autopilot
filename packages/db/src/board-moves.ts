/**
 * Boards an employer may have moved to (T-829 part 2). A retired board is searched once
 * (`move_checked_at`); what the search finds is stored as proposals, one per retired board and new
 * board. Call inside withSystemTx(scope 'discovery'). A proposal registers nothing and crawls nothing.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export interface MoveSearch {
  readonly id: string;
  readonly ats: string;
  readonly slug: string;
  readonly companyId: string | null;
  readonly domain: string | null;
}

export interface ProposedBoard {
  readonly ats: string;
  readonly slug: string;
  readonly evidence: 'same_slug' | 'careers_link';
  readonly detail?: string | undefined;
}

/** How long after retiring a board is still searched: later, the trail has gone cold. */
const SEARCH_WITHIN_DAYS = 60;

/**
 * Claims up to `limit` boards retired as gone that were not searched yet, oldest first. Only a
 * confirmed board is searched (T-894: the company of an unconfirmed one was typed by someone, so its
 * domain is not ours to fetch). Stamping `move_checked_at` is the claim.
 */
export async function claimMoveSearches(tx: Tx, limit: number): Promise<MoveSearch[]> {
  const r = await tx.execute<{
    id: string;
    ats: string;
    slug: string;
    company_id: string | null;
    domain: string | null;
  }>(sql`
    WITH due AS (
      SELECT id FROM company_boards
       WHERE retired_reason = 'gone' AND move_checked_at IS NULL AND confirmed_via IS NOT NULL
         AND retired_at > now() - make_interval(days => ${SEARCH_WITHIN_DAYS})
       ORDER BY retired_at LIMIT ${limit} FOR UPDATE SKIP LOCKED)
    UPDATE company_boards b SET move_checked_at = now()
      FROM due LEFT JOIN company_boards x ON x.id = due.id
      LEFT JOIN companies c ON c.id = x.company_id
     WHERE b.id = due.id
    RETURNING b.id, b.ats, b.slug, b.company_id, c.domain`);
  return r.rows.map((x) => ({
    id: x.id,
    ats: x.ats,
    slug: x.slug,
    companyId: x.company_id,
    domain: x.domain,
  }));
}

/**
 * Stores what a search found, skipping a board the registry already has and live (nothing to
 * propose) and one proposed before. Returns the number of new proposals.
 */
export async function addBoardProposals(
  tx: Tx,
  search: Pick<MoveSearch, 'id' | 'companyId'>,
  found: readonly ProposedBoard[],
): Promise<number> {
  let added = 0;
  for (const b of found) {
    const r = await tx.execute(sql`
      INSERT INTO board_proposals (retired_board_id, company_id, ats, slug, evidence, detail)
      SELECT ${search.id}, ${search.companyId}, ${b.ats}, ${b.slug}, ${b.evidence}, ${b.detail ?? null}
       WHERE NOT EXISTS (SELECT 1 FROM company_boards x
                          WHERE x.ats = ${b.ats} AND x.slug = ${b.slug} AND x.retired_at IS NULL)
      ON CONFLICT (retired_board_id, ats, slug) DO NOTHING`);
    added += r.rowCount ?? 0;
  }
  return added;
}
