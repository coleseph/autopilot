/**
 * Crawl lanes (T-950 D1, D4): which lane and which host a board is crawled from. The database
 * derives both with `app_crawl_lane` and `app_crawl_host_key` (migration 0103), so no insert can
 * leave them empty; these functions are the same mapping for the workers, and
 * apps/workers/src/discovery/lanes.int.test.ts proves the two agree for every registered connector.
 * Nobody chooses a lane by hand.
 */
export const CRAWL_LANE_NAMES = [
  'ats_feed',
  'company_site',
  'job_board',
  'source_finding',
] as const;
export type CrawlLane = (typeof CRAWL_LANE_NAMES)[number];

/** Hiring-system APIs: the T-714 `ats_api` host class. */
const ATS_FEED_HOSTS: Readonly<Record<string, string>> = Object.freeze({
  greenhouse: 'boards-api.greenhouse.io',
  lever: 'api.lever.co',
  ashby: 'api.ashbyhq.com',
  smartrecruiters: 'api.smartrecruiters.com',
  workable: 'apply.workable.com',
});

/** Aggregators (packages/sources/src/aggregators), each with its own host. */
const JOB_BOARD_HOSTS: Readonly<Record<string, string>> = Object.freeze({
  hn_whos_hiring: 'hn.algolia.com',
  the_muse: 'www.themuse.com',
  arbeitnow: 'www.arbeitnow.com',
  adzuna: 'api.adzuna.com',
  usajobs: 'data.usajobs.gov',
});

const FIXED_HOSTS: Readonly<Record<string, string>> = Object.freeze({
  ...ATS_FEED_HOSTS,
  ...JOB_BOARD_HOSTS,
});

export interface BoardKeyInput {
  readonly ats: string;
  readonly slug: string;
  readonly url?: string | null | undefined;
}

export function laneOf(ats: string): CrawlLane {
  if (Object.hasOwn(ATS_FEED_HOSTS, ats)) return 'ats_feed';
  if (Object.hasOwn(JOB_BOARD_HOSTS, ats)) return 'job_board';
  return 'company_site';
}

/** The T-714 host the board is fetched from, lower case; `unknown` when nothing names one. */
export function hostKeyOf(board: BoardKeyInput): string {
  const { ats } = board;
  // T-830 AC 4: a Lever board on the EU host has its own host, so its own budget.
  if (
    ats === 'lever' &&
    /^https?:\/\/(?:jobs|api)\.eu\.lever\.co(?:[/:?#]|$)/i.test(board.url ?? '')
  )
    return 'api.eu.lever.co';
  const fixed = Object.hasOwn(FIXED_HOSTS, ats) ? FIXED_HOSTS[ats] : undefined;
  if (fixed !== undefined) return fixed;
  if (ats === 'recruitee') return `${board.slug.toLowerCase()}.recruitee.com`;
  if (ats === 'teamtailor') return `${board.slug.toLowerCase()}.teamtailor.com`;
  const m = /^https?:\/\/([^/:?#@]+)/.exec(board.url ?? '');
  return m?.[1]?.toLowerCase() ?? 'unknown';
}

export interface LaneSettings {
  /** Boards one worker refreshes at once in this lane. */
  readonly slots: number;
  /** How long a claim lasts unless renewed (a renewal runs at a third of it). */
  readonly leaseSeconds: number;
  /** A board still being refreshed after this long is aborted and fails with the usual backoff. */
  readonly deadlineSeconds: number;
  /** One request's timeout in this lane. */
  readonly requestTimeoutSeconds: number;
}

/** T-821 D5: postings in one detail batch. Ten details at two a second is five seconds. */
export const DETAIL_BATCH = 10;

/**
 * T-950 §D1: per-lane settings. They are starting values chosen to fit the per-host caps (T-714)
 * with three workers; the capacity table in docs/policies/crawler-policy.md shows the headroom and
 * lanes.test.ts keeps every deadline under its lease.
 */
export const CRAWL_LANES: Readonly<Record<CrawlLane, LaneSettings>> = Object.freeze({
  ats_feed: { slots: 16, leaseSeconds: 120, deadlineSeconds: 90, requestTimeoutSeconds: 15 },
  company_site: { slots: 8, leaseSeconds: 300, deadlineSeconds: 240, requestTimeoutSeconds: 20 },
  job_board: { slots: 2, leaseSeconds: 600, deadlineSeconds: 480, requestTimeoutSeconds: 30 },
  source_finding: { slots: 2, leaseSeconds: 600, deadlineSeconds: 480, requestTimeoutSeconds: 30 },
});
