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

/** The SET of `board_id` and `company_id` for the listing's board `boardId`, on the table `alias`. */
export const takeOverColumns = (alias: string, boardId: string): SQL => {
  const j = sql.raw(alias);
  return sql`board_id = CASE WHEN ${ownerGone(alias)} THEN ${boardId}::uuid ELSE ${j}.board_id END,
    company_id = CASE WHEN ${ownerGone(alias)}
                      THEN (SELECT company_id FROM company_boards WHERE id = ${boardId}::uuid)
                      ELSE ${j}.company_id END`;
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
