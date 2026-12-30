/**
 * A detail request that met a bot check, a CAPTCHA, a login wall or a robots.txt refusal
 * (T-821 D6 step 9). Nothing is retried, with other headers or otherwise: the batch is given back
 * and the board is paused on the T-950 D5 schedule, so the claim leaves its rows alone until a
 * list review clears the pause. A host-wide refusal also holds the host.
 *
 * `pauseBoardFromDetail` is the second and last writer of the board row outside a board lease
 * (docs/design/T-950.md D3 names it). It writes the pause and its event and no listing data, and
 * it is not exported from the package.
 */
import { sql } from 'drizzle-orm';
import { clockAt, holdHost, type PauseReason } from './crawl-hold.js';
import type { DetailLease } from './crawl-detail-claim.js';
import type { Tx } from './tx.js';

const PAUSE_BASE_SECONDS = 7 * 24 * 3600;
const PAUSE_MAX_SECONDS = 30 * 24 * 3600;

export interface DetailRefusal {
  readonly reason: PauseReason;
  /** The refusal covers the whole host (a site behind a check, or robots.txt refusing `/`). */
  readonly hostWide: boolean;
  readonly trace?: string | null | undefined;
}

/** Locks the board row and pauses it; does nothing when the board is already paused or retired. */
async function pauseBoardFromDetail(
  tx: Tx,
  boardId: string,
  refusal: DetailRefusal,
  at: ReturnType<typeof clockAt>,
): Promise<{ hostKey: string | null; until: Date } | null> {
  const board = await tx.execute<{ open: boolean }>(sql`
    SELECT (retired_at IS NULL AND (paused_until IS NULL OR paused_until <= ${at})) AS open
      FROM company_boards WHERE id = ${boardId} FOR UPDATE`);
  if (board.rows[0]?.open !== true) return null;
  const r = await tx.execute<{ host_key: string | null; paused_until: Date }>(sql`
    UPDATE company_boards
       SET paused_until = ${at} + make_interval(secs => least(${PAUSE_BASE_SECONDS}::float8 *
             power(2, least(pause_count, 6)), ${PAUSE_MAX_SECONDS}::float8)),
           paused_reason = ${refusal.reason}, pause_count = pause_count + 1
     WHERE id = ${boardId}
     RETURNING host_key, paused_until`);
  const row = r.rows[0];
  if (row === undefined) return null;
  await tx.execute(sql`INSERT INTO crawl_board_events
      (board_id, kind, reason, pause_count, paused_until, lease_seq, trace_id, created_at)
    SELECT id, 'paused', paused_reason, pause_count, paused_until, lease_seq,
           ${refusal.trace ?? null}, ${at}
      FROM company_boards WHERE id = ${boardId}`);
  return { hostKey: row.host_key, until: new Date(row.paused_until) };
}

/**
 * Gives a refused batch back and pauses its board, in one transaction. Lock order as everywhere:
 * the board first, then the queue rows. Rows this lease no longer holds are not touched.
 */
export async function refuseDetailBatch(
  tx: Tx,
  lease: DetailLease,
  refusal: DetailRefusal,
  now?: Date | null,
): Promise<{ readonly paused: boolean; readonly released: number }> {
  const at = clockAt(now);
  const pause = await pauseBoardFromDetail(tx, lease.boardId, refusal, at);
  const freed = await tx.execute(sql`UPDATE posting_detail_queue
    SET leased_by = NULL, lease_until = NULL
    WHERE board_id = ${lease.boardId} AND lease_seq = ${lease.seq} AND leased_by = ${lease.worker}`);
  if (pause !== null && refusal.hostWide && pause.hostKey !== null) {
    await holdHost(tx, {
      hostKey: pause.hostKey,
      until: pause.until,
      reason: refusal.reason,
      setBy: lease.worker,
      now,
    });
  }
  return { paused: pause !== null, released: freed.rowCount ?? 0 };
}
