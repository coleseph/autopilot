/**
 * T-828 D8: which board owns a job. A listing takes over a job whose owner no longer vouches for
 * it: the job is closed, is counted missing, or its owner is retired or unknown. A job that an
 * active board still lists stays where it is, so two healthy addresses for the same postings do not
 * pull it back and forth. The detail queue row of a job moves with it.
 */
import { sql, type SQL } from 'drizzle-orm';
import { textArray } from './sql-arrays.js';
import type { Tx } from './tx.js';

/** True for a job row (`jobs` or the alias `jobs` names) whose owner does not vouch for it. */
const ownerGone = (alias: string): SQL => {
  const j = sql.raw(alias);
  return sql`(${j}.closed_at IS NOT NULL OR ${j}.missing_count > 0 OR ${j}.board_id IS NULL
    OR EXISTS (SELECT 1 FROM company_boards ob WHERE ob.id = ${j}.board_id AND ob.retired_at IS NOT NULL))`;
};

/** True when the board `boardId` is a user's unconfirmed board, which the other users do not see. */
const unconfirmed = (boardId: string): SQL =>
  sql`EXISTS (SELECT 1 FROM company_boards tb WHERE tb.id = ${boardId}::uuid
                AND tb.discovered_via = 'user' AND tb.confirmed_via IS NULL)`;

/**
 * True when the listing's board may take the job: its owner is gone, and the listing is not an
 * unconfirmed board's reaching for a job that a confirmed (or unknown) board held.
 */
const mayTake = (alias: string, boardId: string): SQL => {
  const j = sql.raw(alias);
  return sql`(${ownerGone(alias)} AND NOT (${unconfirmed(boardId)}
    AND NOT EXISTS (SELECT 1 FROM company_boards ob2 WHERE ob2.id = ${j}.board_id
                      AND ob2.discovered_via = 'user' AND ob2.confirmed_via IS NULL)
    AND ${j}.board_id IS NOT NULL))`;
};

/** True when the listing's board takes the job and so changes its company. */
export const movesCompany = (alias: string, boardId: string): SQL =>
  sql`(${mayTake(alias, boardId)}
    AND ${sql.raw(alias)}.company_id IS DISTINCT FROM
        (SELECT company_id FROM company_boards WHERE id = ${boardId}::uuid))`;

/** The SET of `board_id` and `company_id` for the listing's board `boardId`, on the table `alias`. */
export const takeOverColumns = (alias: string, boardId: string): SQL => {
  const j = sql.raw(alias);
  return sql`board_id = CASE WHEN ${mayTake(alias, boardId)} THEN ${boardId}::uuid ELSE ${j}.board_id END,
    company_id = CASE WHEN ${mayTake(alias, boardId)}
                      THEN (SELECT company_id FROM company_boards WHERE id = ${boardId}::uuid)
                      ELSE ${j}.company_id END`;
};

/**
 * For a write that sets no fingerprint or change mark of its own: a job that changes company loses
 * its dedupe fingerprint (the key holds the company) and is marked changed.
 */
export const companyMoveColumns = (alias: string, boardId: string): SQL => {
  const j = sql.raw(alias);
  const moves = movesCompany(alias, boardId);
  return sql`dedupe_fingerprint = CASE WHEN ${moves} THEN NULL ELSE ${j}.dedupe_fingerprint END,
    content_changed_at = CASE WHEN ${moves} THEN now() ELSE ${j}.content_changed_at END`;
};

/**
 * Moves the queue rows of jobs now owned by `boardId` to it: lane, host and a new lease number, so
 * a worker that holds the old lease cannot commit. Call it after a write that may have taken jobs.
 */
export async function moveDetailRows(
  tx: Tx,
  input: {
    readonly sourceId: string;
    readonly boardId: string;
    readonly externalIds: readonly string[];
  },
): Promise<number> {
  if (input.externalIds.length === 0) return 0;
  const r = await tx.execute(sql`
    UPDATE posting_detail_queue q
       SET board_id = j.board_id, crawl_lane = b.crawl_lane, host_key = b.host_key,
           lease_seq = nextval('posting_detail_lease_seq'), leased_by = NULL, lease_until = NULL
      FROM jobs j JOIN company_boards b ON b.id = j.board_id
     WHERE q.job_id = j.id AND j.source_id = ${input.sourceId}::uuid
       AND j.external_id = ANY(${textArray(input.externalIds)})
       AND j.board_id = ${input.boardId}::uuid AND q.board_id <> j.board_id
       AND b.crawl_lane IS NOT NULL AND b.host_key IS NOT NULL`);
  return r.rowCount ?? 0;
}
