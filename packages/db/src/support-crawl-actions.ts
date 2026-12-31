/**
 * The support console's four actions on a crawl board (T-828 D7, migration 0155): recheck, pause,
 * retire and restore. Each is a `support_crawl_*` SECURITY DEFINER function that checks the acting
 * administrator itself, needs a ticket reference, writes a board event and an audit row, and is
 * limited per staff member and hour. Each answers `done` or the reason it refused.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export type CrawlActionResult = 'done' | 'missing' | 'paused' | 'retired' | 'not_operator';

export interface CrawlActionsTx {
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
  return {
    recheckCrawlBoard: (id, t) => run(sql`select support_crawl_recheck(${id}::uuid, ${t}) as r`),
    pauseCrawlBoard: (id, days, t) =>
      run(sql`select support_crawl_pause(${id}::uuid, ${days}::integer, ${t}) as r`),
    retireCrawlBoard: (id, slug, t) =>
      run(sql`select support_crawl_retire(${id}::uuid, ${slug}, ${t}) as r`),
    restoreCrawlBoard: (id, t) => run(sql`select support_crawl_restore(${id}::uuid, ${t}) as r`),
  };
}
