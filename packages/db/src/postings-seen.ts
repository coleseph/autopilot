import { sql } from 'drizzle-orm';
import { movesCompany, moveDetailRows, takeOverColumns } from './board-owner.js';
import { textArray } from './sql-arrays.js';
import type { Tx } from './tx.js';

/** A posting listed again with the same list entry: only its last-seen time moves (T-714 §4). */
export interface SeenPosting {
  readonly externalId: string;
  readonly listingHash: string;
}

/**
 * T-714 §4, T-826: postings that were listed again with an unchanged list entry. On a complete
 * listing the board's own mark says they were seen (last-seen.ts), so only a job that had been
 * closed or was counting absences, or that another board owns, is written: it is open again, as the
 * full upsert would make it.
 * With `touch` (a listing cut short) every one is marked on its own. Only rows whose stored listing
 * hash still matches are touched, so a concurrent change is never hidden. Returns the rows written.
 */
export async function markPostingsSeen(
  tx: Tx,
  input: {
    readonly sourceId: string;
    /** The board that was listed. */
    readonly boardId: string;
    readonly seen: readonly SeenPosting[];
    readonly touch?: boolean | undefined;
  },
): Promise<number> {
  if (input.seen.length === 0) return 0;
  const r = await tx.execute(sql`
    UPDATE jobs j SET ${takeOverColumns('j', input.boardId)},
                      last_seen_at = now(), closed_at = NULL, closed_reason = NULL, missing_count = 0,
                      first_missing_at = NULL,
                      dedupe_fingerprint = CASE WHEN ${movesCompany('j', input.boardId)} THEN NULL ELSE j.dedupe_fingerprint END,
                      content_changed_at = CASE WHEN j.closed_at IS NULL AND NOT ${movesCompany('j', input.boardId)}
                        THEN j.content_changed_at ELSE now() END
    FROM unnest(${textArray(input.seen.map((p) => p.externalId))},
                ${textArray(input.seen.map((p) => p.listingHash))}) AS s(external_id, listing_hash)
    WHERE j.source_id = ${input.sourceId} AND j.external_id = s.external_id
      AND j.listing_hash = s.listing_hash
      AND (${input.touch === true} OR j.closed_at IS NOT NULL OR j.missing_count > 0
           OR j.board_id IS DISTINCT FROM ${input.boardId}::uuid)`);
  await moveDetailRows(tx, {
    sourceId: input.sourceId,
    boardId: input.boardId,
    externalIds: input.seen.map((p) => p.externalId),
  });
  return r.rowCount ?? 0;
}
