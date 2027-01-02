/**
 * The support console's side of the crawl (T-950 part 4, docs/runbooks/crawl.md): the paused boards
 * and the audited lift of a pause. Both are `support_crawl_*` SECURITY DEFINER functions that check
 * the acting administrator themselves; the console passes the id from its own session. Split out of
 * support.ts to keep that file within the lint budget.
 */
import { sql } from 'drizzle-orm';
import { boardSupportTx, type BoardSupportTx } from './support-boards.js';
import { crawlActionsTx, type CrawlActionsTx } from './support-crawl-actions.js';
import { crawlPageTx, type CrawlPageTx } from './support-crawl-page.js';
import type { WeeklyFigures } from './source-report.js';
import type { Tx } from './tx.js';

interface PausedCrawlBoard {
  readonly boardId: string;
  readonly ats: string;
  readonly slug: string;
  readonly hostKey: string | null;
  readonly reason: string;
  readonly pausedUntil: Date;
  /** Pauses in a row; each doubles the wait up to 30 days. */
  readonly pauseCount: number;
}

export interface CrawlSupportTx extends BoardSupportTx, CrawlActionsTx, CrawlPageTx {
  /**
   * Admin role only: the crawl boards that are paused now (a bot check or a robots refusal),
   * latest-ending pause first. Boards hold no user data. Throws 42501 for anyone but an active admin.
   */
  listPausedCrawlBoards(limit: number): Promise<PausedCrawlBoard[]>;
  /**
   * Admin role only: lifts a board's pause early. Records a resume event on the board, drops the
   * host's robots or bot-check hold, and audits `crawl.pause_cleared` (actor support:<staff>, no
   * user, the ticket as reason); at most 20 clears an hour per staff member. Returns false when the
   * board is not paused. Throws 42501 for anyone but an active admin or over the limit, 23514
   * without a ticket reference.
   */
  clearCrawlPause(boardId: string, ticketRef: string): Promise<boolean>;
  /**
   * Admin role only (T-971 D6): the source finder's weekly figures, newest week first. Counts only.
   * Throws 42501 for anyone but an active admin.
   */
  listSourceFinderReports(limit: number): Promise<WeeklyFigures[]>;
}

export function crawlSupportTx(tx: Pick<Tx, 'execute'>): CrawlSupportTx {
  return {
    ...boardSupportTx(tx),
    ...crawlActionsTx(tx),
    ...crawlPageTx(tx),
    async listPausedCrawlBoards(limit) {
      const res = await tx.execute<{
        board_id: string;
        ats: string;
        slug: string;
        host_key: string | null;
        paused_reason: string;
        paused_until: Date | string;
        pause_count: number;
      }>(sql`select * from support_crawl_paused(${limit}::integer)`);
      return res.rows.map((r) => ({
        boardId: r.board_id,
        ats: r.ats,
        slug: r.slug,
        hostKey: r.host_key,
        reason: r.paused_reason,
        pausedUntil: new Date(r.paused_until),
        pauseCount: r.pause_count,
      }));
    },
    async listSourceFinderReports(limit) {
      const res = await tx.execute<{ figures: WeeklyFigures }>(
        sql`select figures from support_source_finder_reports(${limit}::integer)`,
      );
      return res.rows.map((r) => r.figures);
    },
    async clearCrawlPause(boardId, ticketRef) {
      const res = await tx.execute<{ ok: boolean }>(
        sql`select support_crawl_pause_clear(${boardId}::uuid, ${ticketRef}) as ok`,
      );
      return res.rows[0]?.ok === true;
    },
  };
}
