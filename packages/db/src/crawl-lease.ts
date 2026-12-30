/**
 * Numbered board leases (T-950 §D3). A claim stamps `lease_seq + 1`, the worker's id and an expiry
 * on the board, and returns a `BoardLease`. Every write about a board takes that lease: the write
 * transaction begins with `fenceBoard`, which locks the row and throws `LeaseLost` when the number
 * or the holder changed, so a stalled worker whose board was taken over writes nothing at all
 * (no posting, no closure, no cadence, and nothing a listing would enqueue). `lease_seq` is never
 * reset, so an old token never matches again. The clock is injectable: pass `now`, or leave it out
 * to read the database's `now()` once per statement (no skew between worker clocks).
 *
 * Call inside withSystemTx(scope 'discovery'). `withBoardLease` is the one way the crawl writes a
 * refresh: everything a listing causes belongs inside its callback, in the same transaction.
 */
import { sql } from 'drizzle-orm';
import type { DataAccess } from './access.js';
import {
  applyBoardCheck,
  claimBoards,
  clockAt,
  LeaseLost,
  type BoardCheck,
  type BoardLease,
  type DueBoard,
} from './discovery.js';
import type { SystemTxRequest, Tx } from './tx.js';

export { LeaseLost, type BoardLease } from './discovery.js';

export type LeasedBoard = DueBoard & { readonly lease: BoardLease };

export interface LeasedClaim {
  readonly worker: string;
  readonly limit: number;
  /** How long the lease lasts unless renewed, seconds. */
  readonly leaseSeconds: number;
  /** One lane only (T-950 §D1); absent claims from every lane. */
  readonly lane?: string | undefined;
  readonly now?: Date | null | undefined;
  /** T-823: boards on these hosts are not claimed (the lane's fair turns between hosts). */
  readonly skipHosts?: readonly string[] | undefined;
}

/** Claims up to `limit` due boards and leases each one to `worker`. */
export async function claimLeasedBoards(tx: Tx, input: LeasedClaim): Promise<LeasedBoard[]> {
  const rows = await claimBoards(tx, {
    limit: input.limit,
    lease: { worker: input.worker, seconds: input.leaseSeconds },
    lane: input.lane,
    now: input.now,
    skipHosts: input.skipHosts,
    // A leased claim is the crawl's own (scope `discovery`): it learns each board's demand.
    demand: true,
  });
  return rows.map((row) => {
    const { leaseSeq, ...board } = row as DueBoard & { leaseSeq?: string };
    return {
      ...board,
      lease: { boardId: row.id, seq: Number(leaseSeq), worker: input.worker },
    };
  });
}

/**
 * Locks the board row and checks the lease. No row back means the number or holder changed (or the
 * board is gone): the transaction rolls back with `LeaseLost`.
 */
export async function fenceBoard(tx: Tx, lease: BoardLease): Promise<void> {
  const r = await tx.execute(sql`SELECT 1 FROM company_boards
    WHERE id = ${lease.boardId} AND lease_seq = ${lease.seq} AND leased_by = ${lease.worker}
    FOR UPDATE`);
  if ((r.rowCount ?? 0) === 0) throw new LeaseLost(lease);
}

/**
 * The write transaction of one refresh: begins with the fence, so `fn` runs only while the lease
 * is held, and everything it writes lands or rolls back together with the board's own record.
 */
export function withBoardLease<T>(
  data: DataAccess,
  lease: BoardLease,
  request: { readonly reason: string; readonly trace: SystemTxRequest['trace'] },
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return data.withSystemTx({ scope: 'discovery', ...request }, async (tx) => {
    await fenceBoard(tx, lease);
    return fn(tx);
  });
}

/** Records the outcome and frees the lease in the same statement; `LeaseLost` when it was lost. */
export async function recordLeasedBoardCheck(
  tx: Tx,
  lease: BoardLease,
  check: BoardCheck,
  now?: Date | null,
  trace?: string | null,
): Promise<void> {
  await applyBoardCheck(tx, lease.boardId, check, lease, now, trace);
}

/**
 * Extends a lease that is still ours. False means another worker holds the board now, so the
 * refresh must stop (its fetch is aborted) rather than write.
 */
export async function renewBoardLease(
  tx: Tx,
  lease: BoardLease,
  leaseSeconds: number,
  now?: Date | null,
): Promise<boolean> {
  const at = clockAt(now);
  const r = await tx.execute(sql`UPDATE company_boards
    SET lease_until = ${at} + make_interval(secs => ${leaseSeconds})
    WHERE id = ${lease.boardId} AND lease_seq = ${lease.seq} AND leased_by = ${lease.worker}`);
  return (r.rowCount ?? 0) > 0;
}

/**
 * Gives a board back unchanged (the shared host budget deferred it): the lease is freed and
 * nothing else moves, so the board comes due after one interval as before, or at `dueAt` when the
 * budget said when the host is open again (T-950 §D4). False when the lease was already lost,
 * which needs no action.
 */
export async function releaseBoardLease(
  tx: Tx,
  lease: BoardLease,
  dueAt?: Date | null,
): Promise<boolean> {
  const due =
    dueAt === undefined || dueAt === null ? sql`` : sql`, due_at = ${dueAt.toISOString()}`;
  const r =
    await tx.execute(sql`UPDATE company_boards SET leased_by = NULL, lease_until = NULL${due}
    WHERE id = ${lease.boardId} AND lease_seq = ${lease.seq} AND leased_by = ${lease.worker}`);
  return (r.rowCount ?? 0) > 0;
}
