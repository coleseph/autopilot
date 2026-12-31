/**
 * T-828 D3 and D5: one alarm per measure and hiring system, plain thresholds on the gauges the `crawl.measures`
 * pass sets (it works out "yesterday" itself). A system with too few boards, or nothing to divide by, sets no
 * value, and missing data does not raise them; a stopped pass raises the scheduler's stale-job alarm.
 * They ship switched off (`actionsEnabled: false`) and are turned on two days after part 1 is live everywhere.
 * The thresholds are `CRAWL_MEASURES` (alert-rules.ts); infra/test/slo-alarms.test.ts pins them.
 */
import * as cw from 'aws-cdk-lib/aws-cloudwatch';
import { CRAWL_MEASURES, CRAWL_SHAPE_VENDORS } from '@autopilot/observability/alert-rules';

/** The EMF metric builder of slo-alarms.ts (passed in, so the two files do not import each other). */
type Emf = (
  name: string,
  p?: { dims?: Record<string, string>; statistic?: string; minutes?: number },
) => cw.IMetric;

interface AlarmProps {
  threshold: number;
  periods?: number;
  datapoints?: number;
  description: string;
  operator?: cw.ComparisonOperator;
  actionsEnabled?: boolean;
}
type AddAlarm = (id: string, metric: cw.IMetric, p: AlarmProps) => cw.Alarm;

const pct = (x: number) => `${String(Math.round(x * 100))}%`;
const gauge = (emfMetric: Emf, metric: string, vendor: string, minutes: number) =>
  emfMetric(metric, { dims: { vendor }, statistic: 'Minimum', minutes });
const below = (p: Omit<AlarmProps, 'operator' | 'actionsEnabled'>): AlarmProps => ({
  ...p,
  operator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
  actionsEnabled: false,
});

/** Coverage, its change since yesterday, and what the sites list. */
function listedAlarms(alarm: AddAlarm, emf: Emf, vendor: string): void {
  const m = CRAWL_MEASURES;
  alarm(
    `crawl-coverage-${vendor}`,
    gauge(emf, 'crawl.coverage_ratio', vendor, m.coverage.periodMinutes),
    below({
      threshold: m.coverage.alarmBelow,
      description: `Under ${pct(m.coverage.alarmBelow)} of the ${vendor} postings the sites list are stored`,
    }),
  );
  alarm(
    `crawl-coverage-drop-${vendor}`,
    gauge(emf, 'crawl.coverage_change', vendor, m.coverage.periodMinutes),
    below({
      threshold: -m.coverage.alarmDropPoints,
      description: `${vendor} coverage is ${String(m.coverage.alarmDropPoints * 100)} points or more under the same hour yesterday`,
    }),
  );
  alarm(
    `crawl-listed-drop-${vendor}`,
    gauge(emf, 'crawl.listed_change_ratio', vendor, m.listedDrop.periodMinutes),
    below({
      threshold: m.listedDrop.alarmBelow,
      description: `The ${vendor} boards list ${pct(1 - m.listedDrop.alarmBelow)} fewer postings than a day ago`,
    }),
  );
}

/** Freshness, searchable and closed: each over a number of periods. */
function timeAlarms(alarm: AddAlarm, emf: Emf, vendor: string): void {
  const m = CRAWL_MEASURES;
  const fresh = vendor === 'jsonld' ? m.freshness.jsonldAlarmBelow : m.freshness.alarmBelow;
  const over = (periods: number) => ({ periods, datapoints: periods });
  alarm(
    `crawl-freshness-${vendor}`,
    gauge(emf, 'crawl.freshness_ratio', vendor, m.freshness.periodMinutes),
    below({
      threshold: fresh,
      ...over(m.freshness.periods),
      description: `Under ${pct(fresh)} of the active ${vendor} boards were read inside twice their cadence for ${String(m.freshness.periods)} hours`,
    }),
  );
  alarm(
    `crawl-searchable-${vendor}`,
    gauge(emf, 'crawl.searchable_ratio', vendor, m.searchable.periodMinutes),
    below({
      threshold: m.searchable.alarmBelow,
      ...over(m.searchable.periods),
      description: `Under ${pct(m.searchable.alarmBelow)} of new ${vendor} postings are searchable within an hour, for ${String(m.searchable.periods)} hours`,
    }),
  );
  alarm(
    `crawl-closed-${vendor}`,
    gauge(emf, 'crawl.closed_ratio', vendor, m.closed.periodMinutes),
    below({
      threshold: m.closed.alarmBelow,
      ...over(m.closed.periods),
      description: `Under ${pct(m.closed.alarmBelow)} of removed ${vendor} postings were closed within ${String(m.closed.withinHours)} hours, for ${String(m.closed.periods)} hours`,
    }),
  );
}

export function crawlAlarms(alarm: AddAlarm, emfMetric: Emf): void {
  for (const vendor of [...CRAWL_SHAPE_VENDORS, 'jsonld']) {
    listedAlarms(alarm, emfMetric, vendor);
    timeAlarms(alarm, emfMetric, vendor);
  }
  alarm(
    'crawl-stale-host',
    emfMetric('crawl.stale_hosts', {
      statistic: 'Maximum',
      minutes: CRAWL_MEASURES.staleHost.periodMinutes,
    }),
    {
      threshold: CRAWL_MEASURES.staleHost.alarmAt,
      actionsEnabled: false,
      description: `A host with ${String(CRAWL_MEASURES.staleHost.minBoards)} or more active boards has fewer than half of them fresh`,
    },
  );
}
