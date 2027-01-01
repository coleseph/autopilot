/**
 * T-828 D3 and D5: the counts behind the four crawl measures, one row per hour and hiring system. The pass
 * reads one snapshot and overwrites the hour's row; ratios are never stored (whoever reads it divides, and
 * nothing listed means "no data"). Everything comes from `company_boards`, `jobs`, the quarantine, the detail
 * queue, the ledger and `crawl_latency_hourly`: the stored count is taken from `jobs`, the listed count from
 * the crawler, so a bug that drops postings on the way in shows as a gap instead of agreeing with itself.
 */
import { sql } from 'drizzle-orm';
import { CLOSED_WITHIN_HOURS, SEARCHABLE_WITHIN_HOURS } from './crawl-latency.js';
import type { Tx } from './tx.js';

/** Open jobs of a board that has not been read well for this long are "not confirmed" (D3 4). */
const UNCONFIRMED_AFTER_DAYS = 7;
/** How far back the two latency measures look (D3 3). */
const LATENCY_WINDOW_HOURS = 24;

export interface CrawlMeasureRow {
  readonly hour: Date;
  readonly ats: string;
  readonly boardsActive: number;
  readonly boardsNeverRead: number;
  readonly boardsFresh: number;
  readonly boardsPaused: number;
  readonly boardsFailing: number;
  readonly boardsCutOff: number;
  readonly listed: number;
  readonly elsewhere: number;
  readonly stored: number;
  readonly covered: number;
  readonly leftover: number;
  readonly jobsOpen: number;
  readonly jobsUnconfirmed: number;
  readonly quarantined: number;
  readonly detailsWaiting: number;
  readonly searchableWithin: number;
  readonly searchableOver: number;
  readonly searchableWaiting: number;
  readonly closedWithin: number;
  readonly closedOver: number;
  readonly closedWaiting: number;
  readonly listedNowCohort: number;
  readonly listedThenCohort: number;
}

type Raw = Record<keyof CrawlMeasureRow, unknown>;

/** The whole pass as one statement: reads the snapshot, overwrites the hour's rows, returns them. */
const WRITE_MEASURES = sql`
    WITH b AS (
      SELECT id, ats, read_ok_at, listed_count, elsewhere_count, listing_complete,
             (paused_until IS NOT NULL AND paused_until > now()) AS paused,
             (fail_reason IS NOT NULL) AS failing,
             (read_ok_at IS NOT NULL
              AND read_ok_at >= now() - make_interval(secs => 2 * refresh_interval_s)
              AND NOT (paused_until IS NOT NULL AND paused_until > now())) AS fresh
        FROM company_boards WHERE retired_at IS NULL),
    stored AS (
      SELECT j.board_id,
             count(*) FILTER (WHERE j.missing_count = 0)::int AS stored,
             count(*)::int AS open,
             count(*) FILTER (WHERE j.missing_count >= 1
                              AND now() - j.last_seen_at > make_interval(hours => ${CLOSED_WITHIN_HOURS}))::int AS closing_late,
             count(*) FILTER (WHERE j.role_id IS NULL AND j.first_seen_at IS NOT NULL
                              AND j.first_seen_at < now() - make_interval(hours => ${SEARCHABLE_WITHIN_HOURS})
                              AND j.first_seen_at > now() - make_interval(hours => ${LATENCY_WINDOW_HOURS}))::int AS roleless_late
        FROM jobs j WHERE j.closed_at IS NULL AND j.board_id IN (SELECT id FROM b)
       GROUP BY j.board_id),
    prior AS (
      SELECT DISTINCT ON (r.board_id) r.board_id, r.listed
        FROM crawl_board_runs r
       WHERE r.outcome = 'ok' AND r.complete AND r.ended_at <= now() - interval '24 hours'
         AND r.board_id IN (SELECT id FROM b)
       ORDER BY r.board_id, r.ended_at DESC),
    quarantine AS (
      SELECT q.board_id, count(*)::int AS n FROM posting_quarantine q
       WHERE q.board_id IN (SELECT id FROM b) GROUP BY q.board_id),
    waiting AS (
      SELECT j.board_id, count(*)::int AS n
        FROM posting_detail_queue dq JOIN jobs j ON j.id = dq.job_id
       WHERE j.board_id IN (SELECT id FROM b) GROUP BY j.board_id),
    per_board AS (
      SELECT b.ats, b.id, b.paused, b.failing, b.fresh,
             (b.read_ok_at IS NULL) AS never_read,
             (b.read_ok_at IS NOT NULL AND b.listing_complete IS FALSE) AS cut_off,
             (b.read_ok_at IS NOT NULL AND b.listing_complete IS NOT FALSE AND b.listed_count IS NOT NULL) AS counted,
             coalesce(b.listed_count, 0) AS listed, coalesce(b.elsewhere_count, 0) AS elsewhere,
             coalesce(s.stored, 0) AS stored, coalesce(s.open, 0) AS open,
             coalesce(s.closing_late, 0) AS closing_late, coalesce(s.roleless_late, 0) AS roleless_late,
             (b.read_ok_at IS NULL OR b.read_ok_at < now() - make_interval(days => ${UNCONFIRMED_AFTER_DAYS})) AS unconfirmed,
             coalesce(qr.n, 0) AS quarantined, coalesce(w.n, 0) AS waiting,
             p.listed AS prior_listed, (p.board_id IS NOT NULL AND b.read_ok_at IS NOT NULL
                                        AND b.listing_complete IS NOT FALSE AND b.listed_count IS NOT NULL) AS cohort
        FROM b LEFT JOIN stored s ON s.board_id = b.id LEFT JOIN prior p ON p.board_id = b.id
               LEFT JOIN quarantine qr ON qr.board_id = b.id LEFT JOIN waiting w ON w.board_id = b.id),
    agg AS (
      SELECT ats,
        count(*)::int AS boards_active,
        (count(*) FILTER (WHERE never_read))::int AS boards_never_read,
        (count(*) FILTER (WHERE fresh))::int AS boards_fresh,
        (count(*) FILTER (WHERE paused))::int AS boards_paused,
        (count(*) FILTER (WHERE failing))::int AS boards_failing,
        (count(*) FILTER (WHERE cut_off))::int AS boards_cut_off,
        coalesce(sum(greatest(listed - elsewhere, 0)) FILTER (WHERE counted), 0)::int AS listed,
        coalesce(sum(elsewhere) FILTER (WHERE counted), 0)::int AS elsewhere,
        coalesce(sum(stored) FILTER (WHERE counted), 0)::int AS stored,
        coalesce(sum(least(stored, greatest(listed - elsewhere, 0))) FILTER (WHERE counted), 0)::int AS covered,
        coalesce(sum(greatest(stored - greatest(listed - elsewhere, 0), 0)) FILTER (WHERE counted), 0)::int AS leftover,
        coalesce(sum(open), 0)::int AS jobs_open,
        coalesce(sum(open) FILTER (WHERE unconfirmed), 0)::int AS jobs_unconfirmed,
        coalesce(sum(quarantined), 0)::int AS quarantined,
        coalesce(sum(waiting), 0)::int AS details_waiting,
        coalesce(sum(roleless_late), 0)::int AS searchable_waiting,
        coalesce(sum(closing_late), 0)::int AS closed_waiting,
        coalesce(sum(listed) FILTER (WHERE cohort), 0)::int AS listed_now_cohort,
        coalesce(sum(prior_listed) FILTER (WHERE cohort), 0)::int AS listed_then_cohort
        FROM per_board GROUP BY ats),
    lat AS (
      SELECT ats,
        coalesce(sum(within_n) FILTER (WHERE kind = 'searchable'), 0)::int AS searchable_within,
        coalesce(sum(over_n) FILTER (WHERE kind = 'searchable'), 0)::int AS searchable_over,
        coalesce(sum(within_n) FILTER (WHERE kind = 'closed'), 0)::int AS closed_within,
        coalesce(sum(over_n) FILTER (WHERE kind = 'closed'), 0)::int AS closed_over
        FROM crawl_latency_hourly
       WHERE hour > date_trunc('hour', now()) - make_interval(hours => ${LATENCY_WINDOW_HOURS})
       GROUP BY ats)
    INSERT INTO crawl_measures AS m (hour, ats, boards_active, boards_never_read, boards_fresh, boards_paused,
        boards_failing, boards_cut_off, listed, elsewhere, stored, covered, leftover, jobs_open, jobs_unconfirmed,
        quarantined, details_waiting, searchable_within, searchable_over, searchable_waiting, closed_within,
        closed_over, closed_waiting, listed_now_cohort, listed_then_cohort, measured_at)
    SELECT date_trunc('hour', now()), a.ats, a.boards_active, a.boards_never_read, a.boards_fresh, a.boards_paused,
        a.boards_failing, a.boards_cut_off, a.listed, a.elsewhere, a.stored, a.covered, a.leftover, a.jobs_open,
        a.jobs_unconfirmed, a.quarantined, a.details_waiting,
        coalesce(l.searchable_within, 0), coalesce(l.searchable_over, 0), a.searchable_waiting,
        coalesce(l.closed_within, 0), coalesce(l.closed_over, 0), a.closed_waiting,
        a.listed_now_cohort, a.listed_then_cohort, now()
      FROM agg a LEFT JOIN lat l ON l.ats = a.ats
     ORDER BY a.ats
    ON CONFLICT (hour, ats) DO UPDATE SET
        boards_active = EXCLUDED.boards_active, boards_never_read = EXCLUDED.boards_never_read,
        boards_fresh = EXCLUDED.boards_fresh, boards_paused = EXCLUDED.boards_paused,
        boards_failing = EXCLUDED.boards_failing, boards_cut_off = EXCLUDED.boards_cut_off,
        listed = EXCLUDED.listed, elsewhere = EXCLUDED.elsewhere, stored = EXCLUDED.stored,
        covered = EXCLUDED.covered, leftover = EXCLUDED.leftover, jobs_open = EXCLUDED.jobs_open,
        jobs_unconfirmed = EXCLUDED.jobs_unconfirmed, quarantined = EXCLUDED.quarantined,
        details_waiting = EXCLUDED.details_waiting, searchable_within = EXCLUDED.searchable_within,
        searchable_over = EXCLUDED.searchable_over, searchable_waiting = EXCLUDED.searchable_waiting,
        closed_within = EXCLUDED.closed_within, closed_over = EXCLUDED.closed_over,
        closed_waiting = EXCLUDED.closed_waiting, listed_now_cohort = EXCLUDED.listed_now_cohort,
        listed_then_cohort = EXCLUDED.listed_then_cohort, measured_at = EXCLUDED.measured_at
    RETURNING m.hour, m.ats, m.boards_active AS "boardsActive", m.boards_never_read AS "boardsNeverRead",
        m.boards_fresh AS "boardsFresh", m.boards_paused AS "boardsPaused", m.boards_failing AS "boardsFailing",
        m.boards_cut_off AS "boardsCutOff", m.listed, m.elsewhere, m.stored, m.covered, m.leftover,
        m.jobs_open AS "jobsOpen", m.jobs_unconfirmed AS "jobsUnconfirmed", m.quarantined,
        m.details_waiting AS "detailsWaiting", m.searchable_within AS "searchableWithin",
        m.searchable_over AS "searchableOver", m.searchable_waiting AS "searchableWaiting",
        m.closed_within AS "closedWithin", m.closed_over AS "closedOver", m.closed_waiting AS "closedWaiting",
        m.listed_now_cohort AS "listedNowCohort", m.listed_then_cohort AS "listedThenCohort"`;

/**
 * Writes this hour's row for every hiring system with an active board, and returns the rows. The statement
 * timeout is set by the caller's transaction (the pass sets 60 seconds).
 */
export async function writeCrawlMeasures(tx: Tx): Promise<CrawlMeasureRow[]> {
  const res = await tx.execute<Raw>(WRITE_MEASURES);
  return res.rows.map(
    (r) => ({ ...r, hour: new Date(r.hour as string) }) as unknown as CrawlMeasureRow,
  );
}

/**
 * Retention (T-210) for the two tables: neither has an `id`, so the batched purge skips them and this pass does
 * it, by the register's own ages (90 days of counts, 400 days of measures). Returns the rows removed.
 */
export async function purgeOldMeasures(tx: Tx): Promise<number> {
  const a = await tx.execute(
    sql`DELETE FROM crawl_latency_hourly WHERE hour < now() - interval '90 days'`,
  );
  const b = await tx.execute(
    sql`DELETE FROM crawl_measures WHERE hour < now() - interval '400 days'`,
  );
  return (a.rowCount ?? 0) + (b.rowCount ?? 0);
}

/**
 * Coverage of the same hour yesterday per hiring system, for the one alarm that compares with it (D5). A system
 * with too few boards or nothing listed then has no entry.
 */
export async function readCoverageDayAgo(tx: Tx): Promise<ReadonlyMap<string, number>> {
  const res = await tx.execute<{
    ats: string;
    covered: number;
    listed: number;
    boards_active: number;
  }>(sql`
    SELECT ats, covered, listed, boards_active FROM crawl_measures
     WHERE hour = date_trunc('hour', now()) - interval '24 hours'`);
  return new Map(
    res.rows
      .filter((r) => r.boards_active >= MIN_BOARDS_FOR_RATIO && r.listed > 0)
      .map((r) => [r.ats, r.covered / r.listed] as const),
  );
}

/** A host with at least this many active boards is judged as a host (D3 2). */
const STALE_HOST_MIN_BOARDS = 5;

/**
 * Hosts with `STALE_HOST_MIN_BOARDS` or more active boards of which fewer than half are fresh (read well inside
 * twice their cadence, not paused). The names are for the page; the pass publishes only how many there are.
 */
export async function staleHosts(
  tx: Tx,
): Promise<{ hostKey: string; boards: number; fresh: number }[]> {
  const res = await tx.execute<{ host_key: string; boards: number; fresh: number }>(sql`
    SELECT host_key, count(*)::int AS boards,
           (count(*) FILTER (WHERE read_ok_at IS NOT NULL
                              AND read_ok_at >= now() - make_interval(secs => 2 * refresh_interval_s)
                              AND NOT (paused_until IS NOT NULL AND paused_until > now())))::int AS fresh
      FROM company_boards WHERE retired_at IS NULL AND host_key IS NOT NULL
     GROUP BY host_key
    HAVING count(*) >= ${STALE_HOST_MIN_BOARDS}
       AND (count(*) FILTER (WHERE read_ok_at IS NOT NULL
                              AND read_ok_at >= now() - make_interval(secs => 2 * refresh_interval_s)
                              AND NOT (paused_until IS NOT NULL AND paused_until > now())))::numeric * 2 < count(*)
     ORDER BY host_key`);
  return res.rows.map((r) => ({ hostKey: r.host_key, boards: r.boards, fresh: r.fresh }));
}

export interface CrawlRatios {
  readonly coverage: number | null;
  /** Today's listed against the same boards a day ago (the ledger), null without a cohort. */
  readonly listedChange: number | null;
  readonly freshness: number | null;
  readonly searchable: number | null;
  readonly closed: number | null;
}

/** Fewer active boards than this and a system publishes no ratio (D5). */
const MIN_BOARDS_FOR_RATIO = 20;

const share = (good: number, all: number): number | null => (all > 0 ? good / all : null);

/**
 * The ratios of one row. Nothing to divide by gives null ("no data"), never 0 and never 1. The ratios are
 * never stored: this is the one place that divides, for the metrics, the page and the tests.
 */
export function crawlRatios(row: CrawlMeasureRow): CrawlRatios {
  if (row.boardsActive < MIN_BOARDS_FOR_RATIO)
    return { coverage: null, listedChange: null, freshness: null, searchable: null, closed: null };
  return {
    coverage: share(row.covered, row.listed),
    listedChange: share(row.listedNowCohort, row.listedThenCohort),
    freshness: share(row.boardsFresh, row.boardsActive),
    searchable: share(
      row.searchableWithin,
      row.searchableWithin + row.searchableOver + row.searchableWaiting,
    ),
    closed: share(row.closedWithin, row.closedWithin + row.closedOver + row.closedWaiting),
  };
}
