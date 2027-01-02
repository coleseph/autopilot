/**
 * Capacity model for discovery (T-714 §6, AC 4). Computes steady-state requests per host per hour
 * from CRAWL_POLICY, the registry mix and the cadence rule, so the committed limits can be shown to
 * fit the seeded registry. `pnpm gen:capacity` writes the table into docs/policies/crawler-policy.md;
 * the test checks the document matches and that every host is under its cap.
 */
import { CRAWL_POLICY, type CrawlPolicy } from './crawl-policy.js';
import {
  CRAWL_LANES,
  CRAWL_LANE_NAMES,
  laneOf,
  type CrawlLane,
  type LaneSettings,
} from './lanes.js';

export interface RegistryMixRow {
  readonly ats: string;
  readonly host: string;
  readonly boards: number;
  readonly meanPostings: number;
  /** Mean list pages per refresh (SmartRecruiters pages at 100 postings). */
  readonly pagesPerList: number;
  /** True when the list lacks the content, so new or changed postings need a detail request. */
  readonly needsDetail: boolean;
  /** One host per company (Recruitee): counts are per host, not per ATS. */
  readonly perCompanyHost: boolean;
}

/** The seeded registry (T-304 AC: 9,000 boards), by the directory mix. Re-measure after the seed. */
export const SEEDED_REGISTRY: readonly RegistryMixRow[] = [
  {
    ats: 'Greenhouse',
    host: 'boards-api.greenhouse.io',
    boards: 4_500,
    meanPostings: 40,
    pagesPerList: 1,
    needsDetail: true,
    perCompanyHost: false,
  },
  {
    ats: 'Lever',
    host: 'api.lever.co',
    boards: 2_000,
    meanPostings: 25,
    pagesPerList: 1,
    needsDetail: false,
    perCompanyHost: false,
  },
  {
    ats: 'Lever EU',
    host: 'api.eu.lever.co',
    boards: 150,
    meanPostings: 25,
    pagesPerList: 1,
    needsDetail: false,
    perCompanyHost: false,
  },
  {
    ats: 'Ashby',
    host: 'api.ashbyhq.com',
    boards: 1_200,
    meanPostings: 30,
    pagesPerList: 1,
    needsDetail: false,
    perCompanyHost: false,
  },
  {
    ats: 'SmartRecruiters',
    host: 'api.smartrecruiters.com',
    boards: 600,
    meanPostings: 60,
    pagesPerList: 1.6,
    needsDetail: true,
    perCompanyHost: false,
  },
  {
    ats: 'Workable',
    host: 'apply.workable.com',
    boards: 500,
    meanPostings: 15,
    pagesPerList: 1,
    needsDetail: false,
    perCompanyHost: false,
  },
  {
    ats: 'Recruitee',
    host: '<co>.recruitee.com',
    boards: 200,
    meanPostings: 10,
    pagesPerList: 1,
    needsDetail: false,
    perCompanyHost: true,
  },
];

/** Steady-state cadence under §3.2 (15% at 1-3 h, 25% at the 6 h floor, 60% at 12-24 h). */
export const LIST_REFRESHES_PER_BOARD_HOUR = 0.22;
/** Share of postings new or changed per day. */
export const CHANGED_POSTINGS_PER_DAY = 0.03;
/** The weekly detail sweep refetches 1/7 of postings a day, under the same budget. */
export const SWEEP_POSTINGS_PER_DAY = 1 / 7;

export interface CapacityRow {
  readonly host: string;
  readonly listPerHour: number;
  readonly detailPerHour: number;
  readonly totalPerHour: number;
  readonly capPerHour: number;
  /** Hours to drain a cold start (every list and every detail) at the hourly cap. */
  readonly coldStartHours: number;
}

export function capacityRows(
  mix: readonly RegistryMixRow[] = SEEDED_REGISTRY,
  policy: CrawlPolicy = CRAWL_POLICY,
): CapacityRow[] {
  return mix.map((r) => {
    const cls = r.perCompanyHost ? policy.classes.company : policy.classes.ats_api;
    const boards = r.perCompanyHost ? 1 : r.boards;
    const listPerHour = boards * LIST_REFRESHES_PER_BOARD_HOUR * r.pagesPerList;
    const postings = boards * r.meanPostings;
    const detailPerHour = r.needsDetail
      ? (postings * (CHANGED_POSTINGS_PER_DAY + SWEEP_POSTINGS_PER_DAY)) / 24
      : 0;
    const cold = boards * Math.ceil(r.pagesPerList) + (r.needsDetail ? postings : 0);
    return {
      host: r.host,
      listPerHour,
      detailPerHour,
      totalPerHour: listPerHour + detailPerHour,
      capPerHour: cls.perHour,
      coldStartHours: cold / cls.perHour,
    };
  });
}

const fmt = (n: number) => Math.round(n).toLocaleString('en-US');

/** The markdown table written between the capacity markers of the crawler policy. */
export function renderCapacityTable(rows: readonly CapacityRow[] = capacityRows()): string {
  const lines = [
    '| Host | List req/h | Detail req/h | Total/h | Cap/h | Headroom | Cold start |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...rows.map(
      (r) =>
        `| \`${r.host}\` | ${fmt(r.listPerHour)} | ${fmt(r.detailPerHour)} | ${fmt(r.totalPerHour)} | ${fmt(r.capPerHour)} | ${String(Math.round((1 - r.totalPerHour / r.capPerHour) * 100))}% | ${r.coldStartHours.toFixed(1)} h |`,
    ),
  ];
  return lines.join('\n');
}

/** T-950 §D7: boards refreshed per hour by `workers` workers, each running the lane's slots. */
export function laneThroughput(
  lane: LaneSettings,
  workers: number,
  meanRefreshSeconds: number,
): number {
  return (lane.slots * workers * 3600) / meanRefreshSeconds;
}

/**
 * Mean seconds of one refresh by lane, from the fake-transport latencies of the T-950 AC 1 test
 * (median 0.4 s for an ATS API request, 1.2 s for a company host) and the requests a refresh makes.
 */
const MEAN_REFRESH_SECONDS: Readonly<Record<CrawlLane, number>> = Object.freeze({
  ats_feed: 1.2,
  company_site: 3.6,
  job_board: 8,
  source_finding: 8,
});

export const CRAWL_WORKERS = 3;

export interface LaneCapacityRow {
  readonly lane: CrawlLane;
  readonly slots: number;
  readonly needPerHour: number;
  readonly throughputPerHour: number;
}

export function laneCapacityRows(
  mix: readonly RegistryMixRow[] = SEEDED_REGISTRY,
  workers = CRAWL_WORKERS,
): LaneCapacityRow[] {
  return CRAWL_LANE_NAMES.map((lane) => ({
    lane,
    slots: CRAWL_LANES[lane].slots,
    needPerHour: mix
      .filter((r) => laneOf(r.ats.toLowerCase()) === lane)
      .reduce((n, r) => n + r.boards * LIST_REFRESHES_PER_BOARD_HOUR, 0),
    throughputPerHour: laneThroughput(CRAWL_LANES[lane], workers, MEAN_REFRESH_SECONDS[lane]),
  }));
}

export function renderLaneTable(rows: readonly LaneCapacityRow[] = laneCapacityRows()): string {
  return [
    `| Lane | Slots per worker | Refreshes needed/h | Throughput/h (${String(CRAWL_WORKERS)} workers) | Headroom |`,
    '| --- | --- | --- | --- | --- |',
    ...rows.map(
      (r) =>
        `| \`${r.lane}\` | ${String(r.slots)} | ${fmt(r.needPerHour)} | ${fmt(r.throughputPerHour)} | ${r.needPerHour === 0 ? 'n/a' : `${fmt(r.throughputPerHour / r.needPerHour)}x`} |`,
    ),
  ].join('\n');
}

export const LANE_BEGIN = '<!-- lanes:begin (generated by pnpm gen:capacity) -->';
export const LANE_END = '<!-- lanes:end -->';

function replaceBlock(doc: string, begin: string, end: string, table: string): string {
  const start = doc.indexOf(begin);
  const stop = doc.indexOf(end);
  if (start < 0 || stop < start) throw new Error('capacity markers missing');
  return `${doc.slice(0, start + begin.length)}\n\n${table}\n\n${doc.slice(stop)}`;
}

export const CAPACITY_BEGIN = '<!-- capacity:begin (generated by pnpm gen:capacity) -->';
export const CAPACITY_END = '<!-- capacity:end -->';

/** Replaces the generated blocks in the document; throws when a marker pair is missing. */
export function withCapacityTable(doc: string, table: string = renderCapacityTable()): string {
  const hosts = replaceBlock(doc, CAPACITY_BEGIN, CAPACITY_END, table);
  return doc.includes(LANE_BEGIN)
    ? replaceBlock(hosts, LANE_BEGIN, LANE_END, renderLaneTable())
    : hosts;
}
