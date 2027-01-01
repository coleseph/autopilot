/**
 * The crawl ledger (T-828 D2): one row per refresh that learned something, written inside the
 * fenced refresh transaction, after the lease check, so a run that lost its lease leaves no row and
 * one that committed always leaves one. A 304, an unchanged listing and a deferral learned nothing
 * and write none: they would be most of 200,000 rows a day.
 */
import type { CrawlFailReason } from '@autopilot/contracts';
import { sql } from 'drizzle-orm';
import type { ListedPostings } from './job-closure.js';
import { jsonRows } from './json-rows.js';
import type { Tx } from './tx.js';

/** What the listing wrote and found; the ledger row and the board's last listing are made from it. */
export interface RunStats {
  readonly listed: number;
  readonly written: number;
  readonly unchanged: number;
  readonly quarantined: number;
  readonly detailsQueued: number;
  readonly markedMissing: number;
  readonly closed: number;
  readonly held: boolean;
  readonly complete: boolean;
  /** Of the listed postings, those whose job belongs to another active board. */
  readonly elsewhere: number;
}

export const NO_STATS: RunStats = {
  listed: 0,
  written: 0,
  unchanged: 0,
  quarantined: 0,
  detailsQueued: 0,
  markedMissing: 0,
  closed: 0,
  held: false,
  complete: true,
  elsewhere: 0,
};

/** One query on the unique index (source_id, external_id) for the ids a listing named. */
export async function countElsewhere(
  tx: Tx,
  boardId: string,
  listed: readonly ListedPostings[],
): Promise<number> {
  if (listed.every((l) => l.externalIds.length === 0)) return 0;
  const r = await tx.execute<{ n: number }>(sql`
    WITH named AS (
      SELECT (l.source_id)::uuid AS source_id, x.external_id
        FROM jsonb_to_recordset(${jsonRows(
          listed.map((l) => ({ source_id: l.sourceId, external_ids: [...new Set(l.externalIds)] })),
        )}::jsonb) AS l(source_id text, external_ids jsonb),
             jsonb_array_elements_text(l.external_ids) AS x(external_id))
    SELECT count(*)::int AS n
      FROM named
      JOIN jobs j ON j.source_id = named.source_id AND j.external_id = named.external_id
      JOIN company_boards b ON b.id = j.board_id
     WHERE j.board_id <> ${boardId} AND b.retired_at IS NULL`);
  return r.rows[0]?.n ?? 0;
}

/** What a read listing named (T-828 D2); `markedMissing` is the postings it marked missing at first. */
export interface ListingNamed {
  readonly listed: number;
  readonly elsewhere: number;
  readonly complete: boolean;
  readonly markedMissing: number;
}

export interface BoardRun {
  readonly boardId: string;
  readonly leaseSeq: number;
  readonly ats: string;
  readonly traceId: string | null;
  readonly outcome: 'ok' | 'failed' | 'paused';
  readonly reason: CrawlFailReason | null;
  readonly stats: RunStats;
}

/** Writes the run once; a lease number is never used twice for a board. */
export async function recordBoardRun(tx: Tx, run: BoardRun): Promise<void> {
  const s = run.stats;
  await tx.execute(sql`INSERT INTO crawl_board_runs
      (board_id, lease_seq, ats, trace_id, outcome, reason, listed, elsewhere, written, unchanged,
       quarantined, details_queued, marked_missing, closed, held, complete)
    VALUES (${run.boardId}, ${run.leaseSeq}, ${run.ats}, ${run.traceId}, ${run.outcome},
            ${run.reason}, ${s.listed}, ${s.elsewhere}, ${s.written}, ${s.unchanged},
            ${s.quarantined}, ${s.detailsQueued}, ${s.markedMissing}, ${s.closed}, ${s.held},
            ${s.complete})
    ON CONFLICT (board_id, lease_seq) DO NOTHING`);
}
