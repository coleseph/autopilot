/**
 * The crawl lanes' metrics, alarms and scaling numbers (T-950 part 4), in one place so the metric
 * filters (observability.ts), the autoscaling (services-stack.ts) and the tests agree. The metrics
 * come from the `crawl.lane.*` log lines the crawl workers write (apps/workers boot-crawl.ts).
 */
import type { Duration } from 'aws-cdk-lib';
import * as cw from 'aws-cdk-lib/aws-cloudwatch';

/** The namespace the worker metric filters publish to (observability.ts `NS.workers`). */
const CRAWL_METRIC_NAMESPACE = 'Autopilot/Workers';

/** The shortest interval between two refreshes of one board (cadence.ts MIN_INTERVAL_S). */
const CRAWL_MIN_INTERVAL_SECONDS = 3_600;

export const CRAWL_SCALING = {
  /** Scale out when the oldest due board has waited over twice the minimum interval... */
  outAboveSeconds: 2 * CRAWL_MIN_INTERVAL_SECONDS,
  /** ...for ten minutes (one-minute datapoints). */
  outMinutes: 10,
  /** Scale in under half the minimum interval for thirty minutes. */
  inBelowSeconds: CRAWL_MIN_INTERVAL_SECONDS / 2,
  inMinutes: 30,
  minTasks: 1,
} as const;

export const CRAWL_ALARMS = {
  /** Ticket: the backlog is still over two hours after scaling had thirty minutes to catch up. */
  backlogAgeSeconds: 7_200,
  backlogMinutes: 30,
  /** Page: lost leases are over 5% of refreshes for fifteen minutes (leases too short, or stalls). */
  leaseLostRatio: 0.05,
  leaseLostMinutes: 15,
  /** Ticket: more boards than this paused on one host needs a person to look at the host. */
  pausedPerHost: 50,
  pausedMinutes: 15,
  /**
   * Ticket (T-822): this many boards of one hiring system failed within an hour because most of
   * their listing was unreadable. One board can be odd; five means the system changed its shape.
   */
  shapeFailedBoards: 5,
  shapeFailedMinutes: 60,
  /**
   * Tickets (T-821 D9), all on details that can be claimed (paused boards and held hosts are not
   * counted): a detail someone wants has waited over an hour, for 30 minutes; a new posting's
   * detail has waited over 7 days; a weekly sweep's detail has waited over 14 days.
   */
  detailWantedAgeSeconds: 3_600,
  detailWantedMinutes: 30,
  detailNewAgeSeconds: 7 * 86_400,
  detailSweepAgeSeconds: 14 * 86_400,
} as const;

export const crawlMetric = (
  metricName:
    | 'CrawlLaneOldestDueAge'
    | 'CrawlLaneRefreshes'
    | 'CrawlLaneLeaseLost'
    | 'CrawlPausedPerHost'
    | 'CrawlDetailOldestWantedAge'
    | 'CrawlDetailOldestNewAge'
    | 'CrawlDetailOldestSweepAge',
  statistic: 'Maximum' | 'Sum',
  period: Duration,
): cw.Metric => new cw.Metric({ namespace: CRAWL_METRIC_NAMESPACE, metricName, statistic, period });

/** T-822: boards of one hiring system whose listing was mostly unreadable, summed over `period`. */
export const crawlShapeFailedMetric = (vendor: string, period: Duration): cw.Metric =>
  new cw.Metric({
    namespace: CRAWL_METRIC_NAMESPACE,
    metricName: 'CrawlBoardShapeFailed',
    dimensionsMap: { Vendor: vendor },
    statistic: 'Sum',
    period,
  });
