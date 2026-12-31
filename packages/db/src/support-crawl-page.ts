/**
 * The crawler page's reads (T-828 D6, migration 0155): the stored measures (latest hour and the last
 * hour of each day), failing boards by reason, the worst boards and the backlogs. All are
 * `support_crawl_*` SECURITY DEFINER functions that check the acting administrator themselves. Boards and counts
 * hold no user data, so a read writes no audit row. The page divides: ratios are never stored.
 */
import { sql } from 'drizzle-orm';
import type { CrawlMeasureRow } from './crawl-measures.js';
import type { Tx } from './tx.js';

export interface CrawlWorstBoard {
  readonly boardId: string;
  readonly ats: string;
  readonly slug: string;
  readonly state: 'failing' | 'not_fresh' | 'below_coverage';
  /** Open jobs affected (all of a failing or not-fresh board's, the gap for a board below coverage). */
  readonly affected: number;
}

export interface CrawlPageTx {
  /** Admin role only: the latest hour and the last hour of each day of the last `days` days, per system. */
  crawlMeasureRows(days: number): Promise<CrawlMeasureRow[]>;
  /** Admin role only: failing boards by system and reason code. */
  crawlFailReasons(): Promise<
    { ats: string; reason: string; boards: number; since: Date | null }[]
  >;
  /** Admin role only: boards by the open jobs they affect, most first. */
  crawlWorstBoards(limit: number): Promise<CrawlWorstBoard[]>;
  /** Admin role only: due boards by lane (`due:<lane>`) and the details waiting. */
  crawlBacklogs(): Promise<{ what: string; n: number }[]>;
}

const snake = (k: string): string => k.replace(/[A-Z]/gu, (c) => `_${c.toLowerCase()}`);
const COUNTS: readonly (keyof CrawlMeasureRow)[] = [
  'boardsActive',
  'boardsNeverRead',
  'boardsFresh',
  'boardsPaused',
  'boardsFailing',
  'boardsCutOff',
  'listed',
  'elsewhere',
  'stored',
  'covered',
  'leftover',
  'jobsOpen',
  'jobsUnconfirmed',
  'quarantined',
  'detailsWaiting',
  'searchableWithin',
  'searchableOver',
  'searchableWaiting',
  'closedWithin',
  'closedOver',
  'closedWaiting',
  'listedNowCohort',
  'listedThenCohort',
];

export function crawlPageTx(tx: Pick<Tx, 'execute'>): CrawlPageTx {
  return {
    async crawlMeasureRows(days) {
      const res = await tx.execute<{
        hour: Date | string;
        ats: string;
        counts: Record<string, number>;
      }>(sql`select * from support_crawl_measures(${days}::integer)`);
      return res.rows.map((r) => {
        const row: Record<string, unknown> = { hour: new Date(r.hour), ats: r.ats };
        for (const k of COUNTS) row[k] = r.counts[snake(k)] ?? 0;
        return row as unknown as CrawlMeasureRow;
      });
    },
    async crawlFailReasons() {
      const res = await tx.execute<{
        ats: string;
        reason: string;
        boards: number;
        since: Date | string | null;
      }>(sql`select * from support_crawl_reasons()`);
      return res.rows.map((r) => ({
        ats: r.ats,
        reason: r.reason,
        boards: r.boards,
        since: r.since === null ? null : new Date(r.since),
      }));
    },
    async crawlWorstBoards(limit) {
      const res = await tx.execute<{
        board_id: string;
        ats: string;
        slug: string;
        state: CrawlWorstBoard['state'];
        affected: number;
      }>(sql`select * from support_crawl_worst(${limit}::integer)`);
      return res.rows.map((r) => ({
        boardId: r.board_id,
        ats: r.ats,
        slug: r.slug,
        state: r.state,
        affected: r.affected,
      }));
    },
    async crawlBacklogs() {
      const res = await tx.execute<{ what: string; n: number }>(
        sql`select * from support_crawl_backlogs()`,
      );
      return res.rows.map((r) => ({ what: r.what, n: r.n }));
    },
  };
}
