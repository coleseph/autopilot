/**
 * The support console's four actions on a crawl board (T-828 D7, the crawl actions migration): recheck, pause,
 * retire and restore. Each is a `support_crawl_*` SECURITY DEFINER function that checks the acting
 * administrator itself, needs a ticket reference, writes a board event and an audit row, and is
 * limited per staff member and hour. Each answers `done` or the reason it refused.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export type CrawlActionResult = 'done' | 'missing' | 'paused' | 'retired' | 'not_operator';

/** One board as the crawler page shows it (T-828 D6). Slugs and hosts are untrusted text. */
export interface CrawlBoardState {
  readonly boardId: string;
  readonly ats: string;
  readonly slug: string;
  readonly hostKey: string | null;
  readonly lane: string | null;
  readonly health: string | null;
  readonly failureCount: number;
  readonly lastCheckedAt: Date | null;
  readonly readOkAt: Date | null;
  readonly failReason: string | null;
  readonly failingSince: Date | null;
  readonly pausedReason: string | null;
  readonly pausedUntil: Date | null;
  readonly retiredAt: Date | null;
  readonly retiredBy: string | null;
  readonly retiredReason: string | null;
  /** Open jobs the board owns: what a retirement will close unless another board takes them. */
  readonly openJobs: number;
  /** Active boards of the same system and company: they are read in full first on a retirement. */
  readonly siblings: number;
}

export interface CrawlActionsTx {
  /** Admin role only: one board by system and slug, or null. */
  findCrawlBoard(ats: string, slug: string): Promise<CrawlBoardState | null>;
  /** Admin role only: the board is due now. Refused while it is paused or retired. 60 an hour. */
  recheckCrawlBoard(boardId: string, ticketRef: string): Promise<CrawlActionResult>;
  /** Admin role only: pauses the board 7, 30 or 90 days. Refused when it is paused or retired. */
  pauseCrawlBoard(
    boardId: string,
    days: 7 | 30 | 90,
    ticketRef: string,
  ): Promise<CrawlActionResult>;
  /** Admin role only: retires the board; `slug` must be the board's own, typed by the person. */
  retireCrawlBoard(boardId: string, slug: string, ticketRef: string): Promise<CrawlActionResult>;
  /** Admin role only: undoes an operator's retirement; refused for any other retirement. */
  restoreCrawlBoard(boardId: string, ticketRef: string): Promise<CrawlActionResult>;
}

export function crawlActionsTx(tx: Pick<Tx, 'execute'>): CrawlActionsTx {
  const run = async (query: ReturnType<typeof sql>): Promise<CrawlActionResult> => {
    const res = await tx.execute<{ r: CrawlActionResult }>(query);
    return res.rows[0]?.r ?? 'missing';
  };
  const at = (v: Date | string | null): Date | null => (v === null ? null : new Date(v));
  return {
    async findCrawlBoard(ats, slug) {
      const res = await tx.execute<Record<string, string | number | Date | null>>(
        sql`select * from support_crawl_board(${ats}, ${slug})`,
      );
      const r = res.rows[0];
      if (r === undefined) return null;
      const text = (k: string): string | null =>
        r[k] === null || r[k] === undefined ? null : String(r[k]);
      const date = (k: string): Date | null => at(r[k] as Date | string | null);
      return {
        boardId: String(r.board_id),
        ats: String(r.ats),
        slug: String(r.slug),
        hostKey: text('host_key'),
        lane: text('crawl_lane'),
        health: text('health'),
        failureCount: Number(r.failure_count),
        lastCheckedAt: date('last_checked_at'),
        readOkAt: date('read_ok_at'),
        failReason: text('fail_reason'),
        failingSince: date('failing_since'),
        pausedReason: text('paused_reason'),
        pausedUntil: date('paused_until'),
        retiredAt: date('retired_at'),
        retiredBy: text('retired_by'),
        retiredReason: text('retired_reason'),
        openJobs: Number(r.open_jobs),
        siblings: Number(r.siblings),
      };
    },
    recheckCrawlBoard: (id, t) => run(sql`select support_crawl_recheck(${id}::uuid, ${t}) as r`),
    pauseCrawlBoard: (id, days, t) =>
      run(sql`select support_crawl_pause(${id}::uuid, ${days}::integer, ${t}) as r`),
    retireCrawlBoard: (id, slug, t) =>
      run(sql`select support_crawl_retire(${id}::uuid, ${slug}, ${t}) as r`),
    restoreCrawlBoard: (id, t) => run(sql`select support_crawl_restore(${id}::uuid, ${t}) as r`),
  };
}
