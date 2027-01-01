/**
 * What one run of each source finder may use (T-971 D3). These are limits we set ourselves, on top
 * of the per-host limits every fetch already draws from. budgets.test.ts pins them to the table in
 * docs/policies/crawler-policy.md, so neither changes alone; raising one is a reviewed policy
 * change, as for the crawl limits.
 */
export const FINDER_NAMES = ['common_crawl', 'homepage', 'posting_link'] as const;
export type FinderName = (typeof FINDER_NAMES)[number];

export interface FinderBudget {
  /** Requests a run may make, robots.txt included. */
  readonly requests: number;
  /** Megabytes of response bodies a run may read. */
  readonly megabytes: number;
  /** Minutes a run may last. */
  readonly minutes: number;
  /** Companies (homepage) or stored rows (posting_link) a run looks at; absent means no such cap. */
  readonly items?: number;
  /** Hours between runs. */
  readonly everyHours: number;
}

export const FINDER_BUDGETS: Readonly<Record<FinderName, FinderBudget>> = Object.freeze({
  common_crawl: Object.freeze({ requests: 200, megabytes: 50, minutes: 20, everyHours: 24 }),
  homepage: Object.freeze({
    requests: 1_500,
    megabytes: 150,
    minutes: 30,
    items: 500,
    everyHours: 6,
  }),
  posting_link: Object.freeze({
    requests: 0,
    megabytes: 0,
    minutes: 5,
    items: 10_000,
    everyHours: 1,
  }),
});

/** Once a crawl's index is read to the end, the index finder looks for a new crawl this often. */
export const COMMON_CRAWL_IDLE_DAYS = 7;

/** The one host the index finder asks. It has its own, lower limits in CRAWL_POLICY. */
export const COMMON_CRAWL_HOST = 'index.commoncrawl.org';

/** Hosts a finder reaches that are not employers' own: the worker's egress list names exactly these. */
export const FINDER_INDEX_HOSTS: readonly string[] = Object.freeze([COMMON_CRAWL_HOST]);
