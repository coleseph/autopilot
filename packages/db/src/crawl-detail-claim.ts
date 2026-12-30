/**
 * Claiming a detail batch (T-821 D5, docs/design/T-821.md). See crawl-detail.ts for the queue and
 * its fences. Call inside withSystemTx(scope 'discovery').
 */
import { sql } from 'drizzle-orm';
import { dropUnreadDetails, type DetailReason } from './crawl-detail.js';
import { clockAt } from './discovery.js';
import { textArray, uuidArray } from './sql-arrays.js';
import type { Tx } from './tx.js';
/** The lease of one claimed batch: every row of it carries this number and holder. */
export interface DetailLease {
  readonly boardId: string;
  readonly seq: number;
  readonly worker: string;
}

export interface DetailItem {
  readonly jobId: string;
  readonly externalId: string;
  readonly ref: unknown;
  readonly listingHash: string;
  readonly reason: DetailReason;
}

export interface DetailBatch {
  readonly lease: DetailLease;
  readonly board: {
    readonly id: string;
    readonly ats: string;
    readonly slug: string;
    readonly url: string | null;
    readonly hostKey: string;
  };
  readonly items: readonly DetailItem[];
}

export interface DetailClaim {
  readonly lane: string;
  readonly worker: string;
  readonly leaseSeconds: number;
  /** Postings in one batch. */
  readonly limit: number;
  /** Hosts this worker may not take now (T-823: the host is at its share of the slots). */
  readonly skipHosts?: readonly string[] | undefined;
  /**
   * Hosts short of budget for another reason the caller knows (D5: lists are falling behind).
   * They are left alone exactly like a held host.
   */
  readonly shortHosts?: readonly string[] | undefined;
  readonly now?: Date | null | undefined;
}

/** How many boards one claim may step over (in flight, paused or retired) before it gives up. */
const CLAIM_TRIES = 8;

/**
 * Claims one batch: up to `limit` waiting postings of one board, the board of the lane's best
 * waiting row (priority, then `claim_at`) on a host that is open. Leads with the host, so a held
 * host costs nothing however many rows it has, and asks each priority by itself, so rows that are
 * not due yet (backed off, or parked behind a pause) are a range the index skips, not rows the
 * claim reads past (crawl-detail-cost.int.test.ts holds both to a ceiling at 300,000 rows). One board has at most one batch in flight: the
 * claim takes an advisory lock on the board for the length of its transaction and then checks for
 * a live lease, so two concurrent claims can never both take rows of one board (D5 step 3).
 *
 * A board that is paused is left alone until a list review has cleared the pause; its rows are
 * moved behind the pause so later claims do not meet them again. A retired board's rows go.
 */
export async function claimDetailBatch(tx: Tx, opts: DetailClaim): Promise<DetailBatch | null> {
  const at = clockAt(opts.now);
  const closed = [...(opts.skipHosts ?? []), ...(opts.shortHosts ?? [])];
  const stepped: string[] = [];
  for (let attempt = 0; attempt < CLAIM_TRIES; attempt += 1) {
    const head = await tx.execute<{ board_id: string }>(sql`
      WITH RECURSIVE hosts AS (
        (SELECT host_key FROM posting_detail_queue
          WHERE crawl_lane = ${opts.lane} AND state = 'waiting'
          ORDER BY host_key LIMIT 1)
        UNION ALL
        SELECT (SELECT q.host_key FROM posting_detail_queue q
                 WHERE q.crawl_lane = ${opts.lane} AND q.state = 'waiting'
                   AND q.host_key > hosts.host_key
                 ORDER BY q.host_key LIMIT 1)
          FROM hosts WHERE hosts.host_key IS NOT NULL),
      open AS (
        SELECT host_key FROM hosts
         WHERE host_key IS NOT NULL
           AND NOT (host_key = ANY(${textArray(closed)}))
           AND NOT EXISTS (SELECT 1 FROM crawl_host_holds h
                            WHERE h.host_key = hosts.host_key AND h.until > ${at})),
      flying AS (
        SELECT coalesce(array_agg(DISTINCT board_id), '{}'::uuid[]) AS ids
          FROM posting_detail_queue
         WHERE lease_until IS NOT NULL AND lease_until > ${at})
      SELECT pick.board_id
        FROM open, flying,
        generate_series(0, 3) AS p(priority),
        LATERAL (SELECT q.board_id, q.priority, q.claim_at FROM posting_detail_queue q
                  WHERE q.crawl_lane = ${opts.lane} AND q.host_key = open.host_key
                    AND q.priority = p.priority::smallint
                    AND q.state = 'waiting' AND q.claim_at <= ${at}
                    AND NOT (q.board_id = ANY(flying.ids))
                    AND NOT (q.board_id = ANY(${uuidArray(stepped)}))
                  ORDER BY q.claim_at LIMIT 1) pick
       ORDER BY pick.priority, pick.claim_at LIMIT 1`);
    const boardId = head.rows[0]?.board_id;
    if (boardId === undefined) return null;
    stepped.push(boardId);
    const batch = await claimFromBoard(tx, boardId, opts, at);
    if (batch !== null) return batch;
  }
  return null;
}

interface BoardRow extends Record<string, unknown> {
  id: string;
  ats: string;
  slug: string;
  url: string | null;
  host_key: string;
  retired: boolean;
  paused_until: string | null;
  flying: boolean;
}

/**
 * The board of a claim, under the advisory lock that makes "one batch per board" hold between
 * concurrent claims. Null when another claim is on the board, a batch of it is in flight, or it is
 * retired (its rows go) or paused (its rows are parked behind the pause).
 */
async function lockClaimableBoard(
  tx: Tx,
  boardId: string,
  at: ReturnType<typeof clockAt>,
): Promise<BoardRow | null> {
  const lock = await tx.execute<{ ok: boolean }>(sql`
    SELECT pg_try_advisory_xact_lock(hashtextextended('posting_detail:' || ${boardId}, 0)) AS ok`);
  if (lock.rows[0]?.ok !== true) return null;
  const b = await tx.execute<BoardRow>(sql`
    SELECT b.id, b.ats, b.slug, b.url, b.host_key, (b.retired_at IS NOT NULL) AS retired,
           b.paused_until::text AS paused_until,
           EXISTS (SELECT 1 FROM posting_detail_queue q
                    WHERE q.board_id = b.id AND q.lease_until > ${at}) AS flying
      FROM company_boards b WHERE b.id = ${boardId}`);
  const board = b.rows[0];
  if (board === undefined || board.flying) return null;
  if (board.retired) {
    const rows = await tx.execute<{ job_id: string }>(
      sql`SELECT job_id FROM posting_detail_queue WHERE board_id = ${boardId}`,
    );
    await dropUnreadDetails(
      tx,
      rows.rows.map((r) => r.job_id),
    );
    return null;
  }
  if (board.paused_until !== null) {
    // Only the list request may test a pause (D5): park the rows behind it, at least an hour on.
    await tx.execute(sql`UPDATE posting_detail_queue
      SET claim_at = greatest(${board.paused_until}::timestamptz, ${at} + interval '1 hour')
      WHERE board_id = ${boardId} AND state = 'waiting' AND lease_until IS NULL`);
    return null;
  }
  return board;
}

interface ClaimedRow extends Record<string, unknown> {
  job_id: string;
  external_id: string;
  detail_ref: unknown;
  listing_hash: string;
  reason: DetailReason;
  priority: number;
  claim_at: string;
}

const inClaimOrder = (x: ClaimedRow, y: ClaimedRow): number =>
  x.priority - y.priority ||
  x.claim_at.localeCompare(y.claim_at) ||
  x.job_id.localeCompare(y.job_id);

async function claimFromBoard(
  tx: Tx,
  boardId: string,
  opts: DetailClaim,
  at: ReturnType<typeof clockAt>,
): Promise<DetailBatch | null> {
  const board = await lockClaimableBoard(tx, boardId, at);
  if (board === null) return null;
  const seq = await tx.execute<{ seq: string }>(
    sql`SELECT nextval('posting_detail_lease_seq')::text AS seq`,
  );
  const leaseSeq = Number(seq.rows[0]?.seq);
  const rows = await tx.execute<ClaimedRow>(sql`
    UPDATE posting_detail_queue q
       SET lease_seq = ${leaseSeq}, leased_by = ${opts.worker},
           lease_until = ${at} + make_interval(secs => ${opts.leaseSeconds})
      FROM jobs j
     WHERE j.id = q.job_id AND q.job_id IN (
       SELECT job_id FROM posting_detail_queue
        WHERE board_id = ${boardId} AND state = 'waiting' AND claim_at <= ${at}
          AND (lease_until IS NULL OR lease_until <= ${at})
        ORDER BY priority, claim_at, job_id
        LIMIT ${opts.limit}
        FOR UPDATE SKIP LOCKED)
    RETURNING q.job_id, j.external_id, q.detail_ref, q.listing_hash, q.reason, q.priority,
              q.claim_at::text AS claim_at`);
  if (rows.rows.length === 0) return null;
  return {
    lease: { boardId, seq: leaseSeq, worker: opts.worker },
    board: {
      id: board.id,
      ats: board.ats,
      slug: board.slug,
      url: board.url,
      hostKey: board.host_key,
    },
    items: [...rows.rows].sort(inClaimOrder).map((r) => ({
      jobId: r.job_id,
      externalId: r.external_id,
      ref: r.detail_ref,
      listingHash: r.listing_hash,
      reason: r.reason,
    })),
  };
}

/** Extends a batch's lease. False means the rows were cancelled or taken over: stop fetching. */
export async function renewDetailLease(
  tx: Tx,
  lease: DetailLease,
  leaseSeconds: number,
  now?: Date | null,
): Promise<boolean> {
  const at = clockAt(now);
  // The rows are locked in id order, as the commit locks them: a renewal that runs while its own
  // batch commits must wait for it, never deadlock with it (found by the cold-start simulation).
  const r = await tx.execute(sql`
    WITH held AS (
      SELECT job_id FROM posting_detail_queue
       WHERE board_id = ${lease.boardId} AND lease_seq = ${lease.seq}
         AND leased_by = ${lease.worker}
       ORDER BY job_id FOR UPDATE)
    UPDATE posting_detail_queue q
       SET lease_until = ${at} + make_interval(secs => ${leaseSeconds})
      FROM held WHERE q.job_id = held.job_id`);
  return (r.rowCount ?? 0) > 0;
}
