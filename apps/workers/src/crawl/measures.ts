/**
 * The `crawl.measures` scheduled job (T-828 D5, scope `discovery`, every 10 minutes). One pass writes the hour's
 * row of crawl_measures per hiring system and sets the gauges the alarms read. The ratios come from
 * `crawlRatios` (one place that divides); a system with too few boards, or nothing to divide by, sets no value, so
 * "no data" is never read as 0% or 100%. `vendor` is a key of the connector catalogue, never a value from a row.
 */
import { CRAWL_SHAPE_VENDORS } from '@autopilot/observability/alert-rules';
import { currentOrigin, defineGauge } from '@autopilot/observability';
import { closeRetiredBoardJobs, type DataAccess } from '@autopilot/db';
import {
  crawlRatios,
  purgeOldMeasures,
  readCoverageDayAgo,
  staleHosts,
  writeCrawlMeasures,
  type CrawlMeasureRow,
} from '@autopilot/db/crawl-measures';
import { sql } from 'drizzle-orm';

/** A value is reported for 30 minutes, three passes, then dropped: a stopped pass shows as missing data. */
const TTL_MS = 30 * 60_000;
const spec = (name: string, description: string) => ({
  name,
  description,
  unit: '1' as const,
  attributes: ['vendor' as const],
  ttlMs: TTL_MS,
});
const coverage = defineGauge<'vendor'>(
  spec('crawl.coverage_ratio', 'Share of listed postings we hold, 0 to 1'),
);
const coverageChange = defineGauge<'vendor'>(
  spec(
    'crawl.coverage_change',
    'Coverage now minus coverage in the same hour yesterday, in ratio points',
  ),
);
const listedChange = defineGauge<'vendor'>(
  spec('crawl.listed_change_ratio', 'Listed postings now against a day ago, same boards, 0 to 1+'),
);
const freshness = defineGauge<'vendor'>(
  spec('crawl.freshness_ratio', 'Share of active boards read inside twice their cadence'),
);
const searchable = defineGauge<'vendor'>(
  spec('crawl.searchable_ratio', 'Share of new postings searchable within an hour'),
);
const closed = defineGauge<'vendor'>(
  spec('crawl.closed_ratio', 'Share of removed postings closed within 36 hours'),
);
const staleHostCount = defineGauge({
  name: 'crawl.stale_hosts',
  description: 'Hosts with five or more active boards of which fewer than half are fresh',
  unit: '1' as const,
  attributes: [],
  ttlMs: TTL_MS,
});

/** The hiring systems the metrics are published for: the board connectors and the career-page reader. */
const VENDORS: readonly string[] = [...CRAWL_SHAPE_VENDORS, 'jsonld'];

export interface CrawlMeasuresDeps {
  readonly data: DataAccess;
}

/** One value the pass publishes. `vendor` is absent on the stale-host count. */
export interface Published {
  readonly metric: string;
  readonly vendor?: string;
  readonly value: number;
}

const GAUGES: Readonly<Record<string, ReturnType<typeof defineGauge<'vendor'>>>> = {
  'crawl.coverage_ratio': coverage,
  'crawl.coverage_change': coverageChange,
  'crawl.listed_change_ratio': listedChange,
  'crawl.freshness_ratio': freshness,
  'crawl.searchable_ratio': searchable,
  'crawl.closed_ratio': closed,
};

/** What the pass publishes for these rows: only hiring systems with a catalogue key, only where there is data. */
function publishedFor(
  rows: readonly CrawlMeasureRow[],
  before: ReadonlyMap<string, number>,
  staleHostCount: number,
): Published[] {
  const out: Published[] = [{ metric: 'crawl.stale_hosts', value: staleHostCount }];
  for (const row of rows) {
    if (!VENDORS.includes(row.ats)) continue;
    const r = crawlRatios(row);
    const add = (metric: string, value: number | null) => {
      if (value !== null) out.push({ metric, vendor: row.ats, value });
    };
    add('crawl.coverage_ratio', r.coverage);
    const was = before.get(row.ats);
    add(
      'crawl.coverage_change',
      r.coverage !== null && was !== undefined ? r.coverage - was : null,
    );
    add('crawl.listed_change_ratio', r.listedChange);
    add('crawl.freshness_ratio', r.freshness);
    add('crawl.searchable_ratio', r.searchable);
    add('crawl.closed_ratio', r.closed);
  }
  return out;
}

export async function runCrawlMeasures(deps: CrawlMeasuresDeps): Promise<Published[]> {
  const { rows, hosts, before } = await deps.data.withSystemTx(
    { scope: 'discovery', reason: 'write the crawl measures', trace: currentOrigin() },
    async (tx) => {
      await tx.execute(sql`SET LOCAL statement_timeout = '60s'`);
      await purgeOldMeasures(tx);
      return {
        rows: await writeCrawlMeasures(tx),
        hosts: await staleHosts(tx),
        before: await readCoverageDayAgo(tx),
      };
    },
  );
  const published = publishedFor(rows, before, hosts.length);
  for (const p of published) {
    if (p.vendor === undefined) staleHostCount.set(p.value, {});
    else GAUGES[p.metric]?.set(p.value, { vendor: p.vendor });
  }
  return published;
}

/**
 * T-828 D7 step 2: closes what an operator-retired board still owns, a batch at a time, in the same
 * scheduled job as the measures. Returns the number closed.
 */
export async function runRetiredBoardClose(deps: CrawlMeasuresDeps): Promise<number> {
  let total = 0;
  for (let round = 0; round < 20; round += 1) {
    const { closed } = await deps.data.withSystemTx(
      { scope: 'discovery', reason: 'close jobs of retired boards', trace: currentOrigin() },
      (tx) => closeRetiredBoardJobs(tx),
    );
    total += closed;
    if (closed === 0) break;
  }
  return total;
}
