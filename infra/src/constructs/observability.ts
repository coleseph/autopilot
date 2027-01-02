import { Duration, NestedStack, Stack } from 'aws-cdk-lib';
import * as cw from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as iam from 'aws-cdk-lib/aws-iam';
import type * as kms from 'aws-cdk-lib/aws-kms';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subs from 'aws-cdk-lib/aws-sns-subscriptions';
import { Construct } from 'constructs';
import {
  CRAWL_SHAPE_VENDORS,
  CRAWL_BUDGET_USED_ALARM_RATIO,
  EMAIL_REUSE_ALARM_PER_HOUR,
  AUDIT_EXPORT_LAG_ALARM_SECONDS,
  SPEND_FORECAST_ALARM_RATIO,
  ERROR_RATE_THRESHOLD,
  LLM_BUDGET_SHARE,
  METRIC_EVENTS,
  OUTBOX_DEAD_ALARM_THRESHOLD,
  QUEUE_STUCK_SECONDS,
  SEND_ROUTE_HELD_HOURS,
  SECURITY_ALERTS,
  metricFilterPattern,
  SCHEDULER_CHECK_MISSING_MINUTES,
  SCHEDULER_ROLES,
  EMF_NAMESPACE,
  OPS_ALARMS,
  SLO,
} from '@autopilot/observability/alert-rules';
import type { EnvConfig } from '../config.js';
import { CRAWL_ALARMS, crawlMetric, crawlShapeFailedMetric } from './crawl-metrics.js';
import { mobileHealthWidgets } from './mobile-health-widgets.js';
import { emfMetric, SloAlarms } from './slo-alarms.js';

export interface ObservabilityProps {
  readonly config: EnvConfig;
  readonly key: kms.IKey;
  readonly logGroups: readonly logs.ILogGroup[];
  /**
   * The worker log groups (general and privacy). Events only workers log (scheduler, outbox) get
   * their metric filters here alone: the platform stack is near CloudFormation's 500 resource cap.
   */
  readonly workerLogGroups: readonly logs.ILogGroup[];
  /** The crawl fleet's group (T-950): it logs `crawl.*` and the host budget lines, and no scheduler or outbox ones. */
  readonly crawlLogGroups: readonly logs.ILogGroup[];
  readonly loadBalancer: elbv2.IApplicationLoadBalancer;
}

const NS = {
  security: 'Autopilot/Security',
  llm: 'Autopilot/LLM',
  workers: 'Autopilot/Workers',
  app: 'Autopilot/App',
  funnel: 'Autopilot/Funnel',
} as const;

/**
 * Metrics from the structured logs (packages/observability), dashboards and alarms (T-112).
 * Security alerts come from SECURITY_ALERTS so the code, the tests and the infra share one list.
 */
export class Observability extends Construct {
  public readonly topic: sns.Topic;
  public readonly dashboard: cw.Dashboard;
  /**
   * Holds the log metric filters, one resource per filter per log group (about 120). CloudFormation
   * caps a stack at 500 resources; these are the bulk of the platform stack's growth, and they depend
   * on nothing but log group names.
   */
  public readonly filters: NestedStack;
  /** T-718 threshold and burn-rate alarms (their own nested stack). */
  public readonly sloAlarms: SloAlarms;

  constructor(scope: Construct, id: string, props: ObservabilityProps) {
    super(scope, id);
    const { config } = props;
    this.filters = new NestedStack(this, 'MetricFilters');
    this.topic = new sns.Topic(this, 'AlarmTopic', {
      displayName: `Autopilot ${config.name} alarms`,
      masterKey: props.key,
      enforceSSL: true,
    });
    this.topic.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'AllowCloudWatchAlarmsPublish',
        principals: [new iam.ServicePrincipal('cloudwatch.amazonaws.com')],
        actions: ['sns:Publish'],
        resources: [this.topic.topicArn],
        conditions: {
          StringEquals: { 'aws:SourceAccount': Stack.of(this).account },
          ArnLike: {
            'aws:SourceArn': `arn:aws:cloudwatch:${Stack.of(this).region}:${Stack.of(this).account}:alarm:autopilot-${config.name}-*`,
          },
        },
      }),
    );
    if (config.alertEmail !== undefined) {
      this.topic.addSubscription(new subs.EmailSubscription(config.alertEmail));
    }
    const action = new cwActions.SnsAction(this.topic);
    const platformAlarms: cw.Alarm[] = [];

    const alarm = (
      alarmId: string,
      metric: cw.IMetric,
      p: {
        threshold: number;
        periods?: number;
        description: string;
        operator?: cw.ComparisonOperator;
        missing?: cw.TreatMissingData;
      },
    ): cw.Alarm => {
      const a = new cw.Alarm(this, alarmId, {
        alarmName: `autopilot-${config.name}-${alarmId}`,
        alarmDescription: p.description,
        metric,
        threshold: p.threshold,
        evaluationPeriods: p.periods ?? 1,
        comparisonOperator: p.operator ?? cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: p.missing ?? cw.TreatMissingData.NOT_BREACHING,
      });
      a.addAlarmAction(action);
      platformAlarms.push(a);
      return a;
    };

    // Metric filters on every app log group; JSON lines come from createLogger().
    const filter = (
      name: string,
      pattern: string,
      namespace: string,
      metricName: string,
      extra: {
        metricValue?: string;
        dimensions?: Record<string, string>;
        workersOnly?: boolean;
        /** Also (or only) on the crawl fleet's group. */
        crawl?: 'also' | 'only';
      } = {},
    ): void => {
      const targets =
        extra.crawl === 'only'
          ? props.crawlLogGroups
          : extra.crawl === 'also'
            ? [...props.workerLogGroups, ...props.crawlLogGroups]
            : extra.workersOnly
              ? props.workerLogGroups
              : props.logGroups;
      targets.forEach((group, i) => {
        new logs.CfnMetricFilter(this.filters, `${name}${i}`, {
          logGroupName: group.logGroupName,
          filterPattern: pattern,
          metricTransformations: [
            {
              metricNamespace: namespace,
              metricName,
              metricValue: extra.metricValue ?? '1',
              ...(extra.dimensions
                ? {
                    dimensions: Object.entries(extra.dimensions).map(([key, value]) => ({
                      key,
                      value,
                    })),
                  }
                : {}),
              unit: 'None',
            },
          ],
        });
      });
    };

    // Security alerts (T-005 S1).
    const securityAlarms: cw.Alarm[] = [];
    for (const rule of SECURITY_ALERTS) {
      const metricName = rule.id;
      filter(`Sec${rule.id}`, metricFilterPattern(rule.event), NS.security, metricName);
      securityAlarms.push(
        alarm(
          rule.id,
          new cw.Metric({
            namespace: NS.security,
            metricName,
            statistic: 'Sum',
            period: Duration.minutes(rule.periodMinutes),
          }),
          { threshold: rule.threshold, description: `${rule.description} (${rule.source})` },
        ),
      );
    }

    // Errors, LLM cost, queue age, funnel.
    filter('Errors', '{ $.level = "error" }', NS.app, 'Errors');
    filter('LlmCost', metricFilterPattern(METRIC_EVENTS.llmCall), NS.llm, 'CostUsd', {
      metricValue: '$.costUsd',
      dimensions: { Route: '$.route' },
    });
    filter('LlmCostTotal', metricFilterPattern(METRIC_EVENTS.llmCall), NS.llm, 'CostUsdTotal', {
      metricValue: '$.costUsd',
    });
    filter(
      'QueueAge',
      metricFilterPattern(METRIC_EVENTS.queueDepth),
      NS.workers,
      'OldestAgeSeconds',
      {
        metricValue: '$.ageSeconds',
      },
    );
    filter('QueueDepth', metricFilterPattern(METRIC_EVENTS.queueDepth), NS.workers, 'Depth', {
      metricValue: '$.queueDepth',
    });
    filter('Funnel', metricFilterPattern(METRIC_EVENTS.transition), NS.funnel, 'Transitions', {
      dimensions: { ToState: '$.toState' },
    });
    // Outbox delivery (T-711): failures per topic, and dead rows.
    filter(
      'OutboxFailed',
      metricFilterPattern(METRIC_EVENTS.outboxFailed),
      NS.workers,
      'OutboxFailed',
      { dimensions: { Topic: '$.queue' }, workersOnly: true },
    );
    filter('OutboxDead', metricFilterPattern(METRIC_EVENTS.outboxDead), NS.workers, 'OutboxDead', {
      workersOnly: true,
    });
    // Scheduled jobs (T-703): successful and failed runs per job.
    filter(
      'SchedulerOk',
      `{ $.event = "${METRIC_EVENTS.schedulerRun}" && $.outcome = "ok" }`,
      NS.workers,
      'SchedulerRunOk',
      { dimensions: { Job: '$.component' }, workersOnly: true },
    );
    filter(
      'SchedulerFailed',
      `{ $.event = "${METRIC_EVENTS.schedulerRun}" && $.outcome != "ok" }`,
      NS.workers,
      'SchedulerRunFailed',
      { dimensions: { Job: '$.component' }, workersOnly: true },
    );
    // Stale-job checks (T-703 AC 2): the scheduler logs a check line every minute and a stale
    // line per registered job without a success in two periods. Jobs not wired have no row.
    filter(
      'SchedulerAbandoned',
      `{ $.event = "${METRIC_EVENTS.schedulerRun}" && $.outcome = "abandoned" }`,
      NS.workers,
      'SchedulerAbandoned',
      { workersOnly: true },
    );
    filter(
      'SchedulerCheck',
      metricFilterPattern(METRIC_EVENTS.schedulerCheck),
      NS.workers,
      'SchedulerCheck',
      { dimensions: { Role: '$.role' }, workersOnly: true },
    );
    filter(
      'SchedulerDisabled',
      metricFilterPattern(METRIC_EVENTS.schedulerDisabled),
      NS.workers,
      'SchedulerDisabled',
      { workersOnly: true },
    );
    filter(
      'SchedulerStale',
      metricFilterPattern(METRIC_EVENTS.schedulerStale),
      NS.workers,
      'SchedulerStale',
      { workersOnly: true },
    );
    // Worker slots (T-702): recoveries of slots nobody held, and tasks that lost their lease.
    filter(
      'WorkerSlotRecovered',
      metricFilterPattern(METRIC_EVENTS.workerSlotRecovered),
      NS.workers,
      'WorkerSlotRecovered',
      { workersOnly: true },
    );
    filter(
      'WorkerSlotLost',
      metricFilterPattern(METRIC_EVENTS.workerSlotLost),
      NS.workers,
      'WorkerSlotLost',
      { workersOnly: true },
    );
    filter(
      'NotifySenderUnavailable',
      metricFilterPattern(METRIC_EVENTS.notifySenderUnavailable),
      NS.workers,
      'NotifySenderUnavailable',
      { workersOnly: true },
    );
    // T-956 part 6: applications left in `drafted`, and preparations that failed for good.
    filter(
      'DraftedStuck',
      metricFilterPattern(METRIC_EVENTS.draftedStuck),
      NS.workers,
      'DraftedStuck',
      {
        workersOnly: true,
      },
    );
    filter(
      'DraftPrepareFailed',
      metricFilterPattern(METRIC_EVENTS.draftPrepareFailed),
      NS.workers,
      'DraftPrepareFailed',
      { workersOnly: true },
    );

    filter(
      'KvUnavailable',
      metricFilterPattern(METRIC_EVENTS.kvUnavailable),
      NS.app,
      'KvUnavailable',
    );
    filter(
      'CrawlBudgetUnavailable',
      metricFilterPattern(METRIC_EVENTS.crawlBudgetUnavailable),
      NS.workers,
      'CrawlBudgetUnavailable',
      { workersOnly: true, crawl: 'also' },
    );
    filter(
      'JobSearchReconcileFixed',
      metricFilterPattern(METRIC_EVENTS.jobSearchReconcileFixed),
      NS.workers,
      'JobSearchReconcileFixed',
      { metricValue: '$.count', workersOnly: true },
    );
    filter(
      'CrawlHostBudgetUsed',
      metricFilterPattern(METRIC_EVENTS.crawlHostBudgetUsed),
      NS.workers,
      'CrawlHostBudgetUsed',
      {
        metricValue: '$.ratio',
        dimensions: { HostClass: '$.hostClass' },
        workersOnly: true,
        crawl: 'also',
      },
    );
    // T-950 part 4: the crawl lanes' counters (boot-crawl.ts). The oldest due age is read as a
    // maximum over every lane (all lanes share the one-hour minimum interval), the rest as sums.
    filter(
      'CrawlLaneOldestDueAge',
      metricFilterPattern(METRIC_EVENTS.crawlLaneOldestDueAge),
      NS.workers,
      'CrawlLaneOldestDueAge',
      { metricValue: '$.ageSeconds', crawl: 'only' },
    );
    filter(
      'CrawlLaneRefreshes',
      metricFilterPattern(METRIC_EVENTS.crawlLaneRefreshes),
      NS.workers,
      'CrawlLaneRefreshes',
      { crawl: 'only' },
    );
    filter(
      'CrawlLaneLeaseLost',
      metricFilterPattern(METRIC_EVENTS.crawlLaneLeaseLost),
      NS.workers,
      'CrawlLaneLeaseLost',
      { crawl: 'only' },
    );
    filter(
      'CrawlPausedPerHost',
      metricFilterPattern(METRIC_EVENTS.crawlPausedPerHost),
      NS.workers,
      'CrawlPausedPerHost',
      { metricValue: '$.count', crawl: 'only' },
    );
    // T-822: a board whose listing was mostly unreadable, counted under its hiring system.
    filter(
      'CrawlBoardShapeFailed',
      metricFilterPattern(METRIC_EVENTS.crawlBoardShapeFailed),
      NS.workers,
      'CrawlBoardShapeFailed',
      { dimensions: { Vendor: '$.vendor' }, crawl: 'only' },
    );
    // T-821 D9: the detail queue. Ages are read as a maximum over the lanes; the counters by
    // hiring system. `crawl.detail.gave_up` is the detail side of the shape alarm's question.
    for (const [name, event] of [
      ['CrawlDetailOldestWantedAge', METRIC_EVENTS.crawlDetailOldestWantedAge],
      ['CrawlDetailOldestNewAge', METRIC_EVENTS.crawlDetailOldestNewAge],
      ['CrawlDetailOldestSweepAge', METRIC_EVENTS.crawlDetailOldestSweepAge],
    ] as const) {
      filter(name, metricFilterPattern(event), NS.workers, name, {
        metricValue: '$.ageSeconds',
        crawl: 'only',
      });
    }
    filter(
      'CrawlDetailWaiting',
      metricFilterPattern(METRIC_EVENTS.crawlDetailWaiting),
      NS.workers,
      'CrawlDetailWaiting',
      { metricValue: '$.count', dimensions: { Lane: '$.lane' }, crawl: 'only' },
    );
    for (const [name, event] of [
      ['CrawlDetailRead', METRIC_EVENTS.crawlDetailRead],
      ['CrawlDetailSuperseded', METRIC_EVENTS.crawlDetailSuperseded],
      ['CrawlDetailGaveUp', METRIC_EVENTS.crawlDetailGaveUp],
      ['CrawlDetailGone', METRIC_EVENTS.crawlDetailGone],
      ['CrawlDetailBlockedChanged', METRIC_EVENTS.crawlDetailBlockedChanged],
    ] as const) {
      filter(name, metricFilterPattern(event), NS.workers, name, {
        metricValue: '$.count',
        dimensions: { Vendor: '$.vendor' },
        crawl: 'only',
      });
    }
    filter(
      'CrawlDetailDeferred',
      metricFilterPattern(METRIC_EVENTS.crawlDetailDeferred),
      NS.workers,
      'CrawlDetailDeferred',
      { dimensions: { Vendor: '$.vendor' }, crawl: 'only' },
    );
    // T-821 D9: an application held over an hour because its job's form is still being read.
    filter(
      'ApplicationsHeldFormReading',
      metricFilterPattern(METRIC_EVENTS.applicationsHeldFormReading),
      NS.workers,
      'ApplicationsHeldFormReading',
      { workersOnly: true },
    );
    filter(
      'EnrichBacklog',
      metricFilterPattern(METRIC_EVENTS.enrichBacklog),
      NS.workers,
      'EnrichBacklog',
      { metricValue: '$.count', dimensions: { Level: '$.level' }, workersOnly: true },
    );
    filter(
      'SpendForecastRatio',
      metricFilterPattern(METRIC_EVENTS.spendForecast),
      NS.workers,
      'SpendForecastRatio',
      { metricValue: '$.ratio', dimensions: { Route: '$.route' }, workersOnly: true },
    );
    // CO-24 (AB-06): one line per mailbox shared between accounts; a total for the alarm and a
    // per-pair series for the dashboard.
    filter('EmailReuse', metricFilterPattern(METRIC_EVENTS.emailReuse), NS.app, 'EmailReuse');
    filter(
      'EmailReusePair',
      metricFilterPattern(METRIC_EVENTS.emailReuse),
      NS.app,
      'EmailReusePair',
      { dimensions: { Pair: '$.pair' } },
    );
    // CO-20: the audit export job logs its lag on every run (0 when idle), a failure, and the
    // daily reconciliation result, per stream.
    const streamDimension = { Stream: '$.stream' };
    filter(
      'AuditExportLag',
      metricFilterPattern(METRIC_EVENTS.auditExportLag),
      NS.workers,
      'AuditExportLagSeconds',
      { metricValue: '$.ageSeconds', dimensions: streamDimension, workersOnly: true },
    );
    filter(
      'AuditExportFailed',
      metricFilterPattern(METRIC_EVENTS.auditExportFailed),
      NS.workers,
      'AuditExportFailed',
      { dimensions: streamDimension, workersOnly: true },
    );
    filter(
      'AuditExportGap',
      metricFilterPattern(METRIC_EVENTS.auditExportGap),
      NS.workers,
      'AuditExportGapDays',
      { metricValue: '$.count', dimensions: streamDimension, workersOnly: true },
    );
    // T-959 D9: the route health monitor closed automatic sending on a system and route.
    filter(
      'SendRouteClosed',
      metricFilterPattern(METRIC_EVENTS.sendRouteClosed),
      NS.workers,
      'SendRouteClosed',
      { workersOnly: true },
    );
    // T-971 D6: a source finder's boards of the last 90 days are mostly dead, two weeks running.
    filter(
      'SourceFinderDeadShare',
      metricFilterPattern(METRIC_EVENTS.sourceFinderDeadShare),
      NS.workers,
      'SourceFinderDeadShare',
      { workersOnly: true },
    );
    // T-754 D16: filling ("we fill, the person sends") was closed on a hiring system.
    filter(
      'FillSwitchClosed',
      metricFilterPattern(METRIC_EVENTS.fillSwitchClosed),
      NS.workers,
      'FillSwitchClosed',
      { workersOnly: true },
    );
    filter(
      'LlmBudgetSettleFailed',
      metricFilterPattern(METRIC_EVENTS.llmBudgetSettleFailed),
      NS.app,
      'LlmBudgetSettleFailed',
    );

    const errors = new cw.Metric({
      namespace: NS.app,
      metricName: 'Errors',
      statistic: 'Sum',
      period: Duration.minutes(5),
    });
    alarm('error-rate', errors, {
      threshold: ERROR_RATE_THRESHOLD,
      description: 'Application error rate is high',
    });

    // The shared store (ADR-0027) is failing: auth routes are answering 503.
    alarm(
      'kv-unavailable',
      new cw.Metric({
        namespace: NS.app,
        metricName: 'KvUnavailable',
        statistic: 'Sum',
        period: Duration.minutes(5),
      }),
      { threshold: 5, description: 'The shared KV store is unavailable (auth fails closed)' },
    );

    // T-714: the shared crawl budget is failing, so discovery is paused (it never falls back).
    alarm(
      'crawl-budget-unavailable',
      new cw.Metric({
        namespace: NS.workers,
        metricName: 'CrawlBudgetUnavailable',
        statistic: 'Sum',
        period: Duration.minutes(15),
      }),
      {
        threshold: 3,
        description: 'The shared crawl budget store is unavailable; discovery is paused',
      },
    );

    // T-953 D5: a terms review task has stayed open for 14 days (the weekly watcher logs one line per task).
    filter(
      'TermsTaskOverdue',
      metricFilterPattern(METRIC_EVENTS.termsTaskOverdue),
      NS.workers,
      'TermsTaskOverdue',
      { workersOnly: true },
    );
    alarm(
      'terms-task-overdue',
      new cw.Metric({
        namespace: NS.workers,
        metricName: 'TermsTaskOverdue',
        statistic: 'Sum',
        period: Duration.days(1),
      }),
      {
        threshold: 1,
        description:
          'A terms review task has been open for 14 days; an operator must close it in the admin console',
      },
    );

    // T-714 §6.4: an ATS API host above 80% of its hourly cap for 3 hours; grow the cap or cadence.
    alarm(
      'crawl-host-budget-high',
      new cw.Metric({
        namespace: NS.workers,
        metricName: 'CrawlHostBudgetUsed',
        dimensionsMap: { HostClass: 'ats_api' },
        statistic: 'Maximum',
        period: Duration.hours(1),
      }),
      {
        threshold: CRAWL_BUDGET_USED_ALARM_RATIO,
        periods: 3,
        description: 'An ATS API host has used over 80% of its hourly crawl cap for 3 hours',
      },
    );

    // T-950 part 4: the crawl lanes. Autoscaling (services-stack) acts first; these tell a person.
    alarm(
      'crawl-backlog-old',
      crawlMetric('CrawlLaneOldestDueAge', 'Maximum', Duration.minutes(5)),
      {
        threshold: CRAWL_ALARMS.backlogAgeSeconds,
        periods: CRAWL_ALARMS.backlogMinutes / 5,
        operator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
        description:
          'Ticket: a crawl lane has had a board due for over 2 hours for 30 minutes, with autoscaling at its ' +
          'limit or not helping. Runbook: docs/runbooks/crawl.md',
      },
    );
    alarm(
      'crawl-lease-lost-high',
      new cw.MathExpression({
        expression: '100 * lost / refreshes',
        usingMetrics: {
          lost: crawlMetric('CrawlLaneLeaseLost', 'Sum', Duration.minutes(5)),
          refreshes: crawlMetric('CrawlLaneRefreshes', 'Sum', Duration.minutes(5)),
        },
        period: Duration.minutes(5),
      }),
      {
        threshold: CRAWL_ALARMS.leaseLostRatio * 100,
        periods: CRAWL_ALARMS.leaseLostMinutes / 5,
        operator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
        description:
          'Page: over 5% of crawl refreshes found their lease taken for 15 minutes: leases are too short or ' +
          'workers are stalling, and boards are being refreshed twice. Runbook: docs/runbooks/crawl.md',
      },
    );
    alarm('crawl-host-paused', crawlMetric('CrawlPausedPerHost', 'Maximum', Duration.minutes(5)), {
      threshold: CRAWL_ALARMS.pausedPerHost,
      periods: CRAWL_ALARMS.pausedMinutes / 5,
      operator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
      description:
        'Ticket: over 50 boards are paused on one host (a bot check or a robots rule). Find the host in the ' +
        'crawl.paused_per_host log line and read docs/runbooks/crawl.md before clearing any pause',
    });
    // T-821 D9: the detail queue, counting only details that can be claimed now.
    alarm(
      'crawl-detail-wanted-old',
      crawlMetric('CrawlDetailOldestWantedAge', 'Maximum', Duration.minutes(5)),
      {
        threshold: CRAWL_ALARMS.detailWantedAgeSeconds,
        periods: CRAWL_ALARMS.detailWantedMinutes / 5,
        operator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
        description:
          'Ticket: a posting someone wants has waited over an hour for its application form to be read, for ' +
          '30 minutes. Its job says the form is still being read. Runbook: docs/runbooks/crawl.md',
      },
    );
    alarm(
      'crawl-detail-new-old',
      crawlMetric('CrawlDetailOldestNewAge', 'Maximum', Duration.hours(1)),
      {
        threshold: CRAWL_ALARMS.detailNewAgeSeconds,
        operator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
        description:
          'Ticket: a new posting has waited over 7 days for its detail to be read: the detail queue is not ' +
          'draining. Runbook: docs/runbooks/crawl.md',
      },
    );
    alarm(
      'crawl-detail-sweep-old',
      crawlMetric('CrawlDetailOldestSweepAge', 'Maximum', Duration.hours(1)),
      {
        threshold: CRAWL_ALARMS.detailSweepAgeSeconds,
        operator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
        description:
          'Ticket: a weekly re-read of a stored form has waited over 14 days, so stored forms may be older ' +
          'than a week. Runbook: docs/runbooks/crawl.md',
      },
    );
    // T-822: one alarm per hiring system, never one per board. Its boards store nothing new and
    // close nothing while their listings are unreadable, so this is a ticket for the connector.
    for (const vendor of CRAWL_SHAPE_VENDORS) {
      alarm(
        `crawl-shape-changed-${vendor}`,
        crawlShapeFailedMetric(vendor, Duration.minutes(CRAWL_ALARMS.shapeFailedMinutes)),
        {
          threshold: CRAWL_ALARMS.shapeFailedBoards,
          description:
            `Ticket: ${String(CRAWL_ALARMS.shapeFailedBoards)} or more ${vendor} boards failed in an hour because most of ` +
            'their postings could not be read: the hiring system changed its response. Its boards keep ' +
            'their jobs and close none until the connector is fixed. Runbook: docs/runbooks/crawl.md',
        },
      );
    }

    // T-713 section 6: a route's forecast spend is over 80% of its daily limit for 3 passes. The
    // pass runs about every 15 minutes, so three 15-minute periods are three passes.
    for (const route of ['extractRequirements', 'extractKnockouts']) {
      alarm(
        `spend-forecast-high-${route}`,
        new cw.Metric({
          namespace: NS.workers,
          metricName: 'SpendForecastRatio',
          dimensionsMap: { Route: route },
          statistic: 'Maximum',
          period: Duration.minutes(15),
        }),
        {
          threshold: SPEND_FORECAST_ALARM_RATIO,
          periods: 3,
          description: `The ${route} spend forecast is over 80% of its daily budget for 3 passes`,
        },
      );
    }

    // CO-24: more than five shared-mailbox hits in an hour. The audit events are the review signal.
    alarm(
      'email-reuse',
      new cw.Metric({
        namespace: NS.app,
        metricName: 'EmailReuse',
        statistic: 'Sum',
        period: Duration.hours(1),
      }),
      {
        threshold: EMAIL_REUSE_ALARM_PER_HOUR,
        operator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
        description: 'More than 5 accounts an hour share a mailbox with another account (AB-06)',
      },
    );

    // CO-20 (TM-OBS-02): the locked copy of the audit trail must keep up. Lag counts seconds past
    // the 15 minute window; a missing report means the job is not running, which also pages.
    for (const stream of ['audit', 'staff']) {
      const dims = { Stream: stream };
      alarm(
        `audit-export-lag-${stream}`,
        new cw.Metric({
          namespace: NS.workers,
          metricName: 'AuditExportLagSeconds',
          dimensionsMap: dims,
          statistic: 'Maximum',
          period: Duration.minutes(5),
        }),
        {
          threshold: AUDIT_EXPORT_LAG_ALARM_SECONDS,
          periods: 3,
          missing: cw.TreatMissingData.BREACHING,
          description: `The ${stream} audit export is more than 15 minutes behind, or not running (CO-20)`,
        },
      );
      alarm(
        `audit-export-gap-${stream}`,
        new cw.Metric({
          namespace: NS.workers,
          metricName: 'AuditExportGapDays',
          dimensionsMap: dims,
          statistic: 'Maximum',
          period: Duration.days(1),
        }),
        {
          threshold: 1,
          description: `Some ${stream} audit rows were never exported: the daily reconciliation found a day with more rows than exported (CO-20)`,
        },
      );
    }
    alarm(
      'audit-export-failed',
      new cw.Metric({
        namespace: NS.workers,
        metricName: 'AuditExportFailed',
        statistic: 'Sum',
        period: Duration.minutes(5),
      }),
      {
        threshold: 1,
        description: 'An audit export run failed to write an object or to move its cursor (CO-20)',
      },
    );

    // T-971 D6: a ticket, not a page: the finder's rules need a look, nothing is down.
    alarm(
      'source-finder-dead-share',
      new cw.Metric({
        namespace: NS.workers,
        metricName: 'SourceFinderDeadShare',
        statistic: 'Sum',
        period: Duration.minutes(5),
      }),
      {
        threshold: 1,
        description:
          'Over half of the boards a source finder added in the last 90 days are retired or failing, two weeks running (T-971; docs/runbooks/crawl.md)',
      },
    );

    // T-959 D9: automatic sending was closed on a system; queued sends went back to one click.
    alarm(
      'send-route-closed',
      new cw.Metric({
        namespace: NS.workers,
        metricName: 'SendRouteClosed',
        statistic: 'Sum',
        period: Duration.minutes(5),
      }),
      {
        threshold: 1,
        description:
          'The route health monitor closed automatic sending on a hiring system (T-959; docs/design/T-959.md D9)',
      },
    );

    // T-754 D16: filling was closed on a system; nobody's form is filled there until a person reopens it.
    alarm(
      'fill-switch-closed',
      new cw.Metric({
        namespace: NS.workers,
        metricName: 'FillSwitchClosed',
        statistic: 'Sum',
        period: Duration.minutes(5),
      }),
      {
        threshold: 1,
        description:
          'Filling was closed on a hiring system after a visible check, a block page or a tool tag (T-754; docs/design/T-754.md D16)',
      },
    );

    // T-961 D4: a path that changes what a role shows did not refresh its search row.
    alarm(
      'job-search-reconcile-fixed',
      new cw.Metric({
        namespace: NS.workers,
        metricName: 'JobSearchReconcileFixed',
        statistic: 'Sum',
        period: Duration.minutes(5),
      }),
      {
        threshold: 1,
        description:
          'The search reconcile job had to repair rows: a writer is missing its refresh (T-961)',
      },
    );

    // T-712: a model budget hold was not settled; once it expires the day under-counts spend.
    alarm(
      'llm-budget-settle-failed',
      new cw.Metric({
        namespace: NS.app,
        metricName: 'LlmBudgetSettleFailed',
        statistic: 'Sum',
        period: Duration.minutes(15),
      }),
      {
        threshold: 1,
        description: 'A model budget settle failed; daily LLM spend may be under-counted',
      },
    );

    const alb5xx = props.loadBalancer.metrics.httpCodeElb(elbv2Code5xx(), {
      period: Duration.minutes(5),
      statistic: 'Sum',
    });
    alarm('alb-5xx', alb5xx, { threshold: 10, description: 'Load balancer is returning 5xx' });
    // T-817: the alarm above counts 5xx the balancer makes itself. This one counts what the web and
    // API targets answered with, so a failing service shows here even when the balancer is healthy.
    // Two periods in a row, and quiet periods report nothing, which is fine.
    alarm(
      'alb-target-5xx',
      props.loadBalancer.metrics.httpCodeTarget(elbv2.HttpCodeTarget.TARGET_5XX_COUNT, {
        period: Duration.minutes(5),
        statistic: 'Sum',
      }),
      {
        threshold: OPS_ALARMS.target5xx,
        periods: 2,
        description: `Web or API targets answered ${String(OPS_ALARMS.target5xx)} or more requests with 5xx in each of 2 periods of 5 minutes`,
      },
    );

    // The oldest due outbox row, from ops.metrics_snapshot (EMF). The log-filter metric this alarm used
    // to watch (queue.depth) is published by nothing, so it never fired. The snapshot always reports a
    // value, so missing data means the job stopped and counts as breaching.
    const queueAge = emfMetric('outbox.oldest_pending_seconds', {
      statistic: 'Maximum',
      minutes: 5,
    });
    alarm('queue-stuck', queueAge, {
      threshold: QUEUE_STUCK_SECONDS,
      periods: 2,
      missing: cw.TreatMissingData.BREACHING,
      description:
        'The oldest due outbox row has waited too long, or the snapshot stopped reporting (queue stuck)',
    });

    // T-959 part 3: an open send route with no health check for 48 hours is held (nobody can send
    // on it) and nothing else says so. Hours the longest hold has lasted, from the same snapshot;
    // past a day somebody must look. A stopped snapshot is the queue-stuck alarm's business.
    alarm(
      'send-route-held',
      emfMetric('send_route.held_hours', { statistic: 'Maximum', minutes: 5 }),
      {
        threshold: SEND_ROUTE_HELD_HOURS,
        periods: 2,
        description:
          'An open send route has been held for more than a day because its daily health check stopped (T-959; docs/runbooks/zero-click-pilot.md)',
      },
    );

    const outboxDead = new cw.Metric({
      namespace: NS.workers,
      metricName: 'OutboxDead',
      statistic: 'Sum',
      period: Duration.minutes(5),
    });
    // T-703 AC 2: a registered job has gone two periods without a success.
    alarm(
      'scheduler-stale',
      new cw.Metric({
        namespace: NS.workers,
        metricName: 'SchedulerStale',
        statistic: 'Sum',
        period: Duration.minutes(5),
      }),
      {
        threshold: 1,
        description: 'A scheduled job has not completed in two periods; the log names it (T-703)',
      },
    );
    // T-702: a recovery is normal after a scale-in or one crash; several in an hour mean tasks keep dying
    // or losing their slots.
    alarm(
      'worker-slot-recoveries',
      new cw.Metric({
        namespace: NS.workers,
        metricName: 'WorkerSlotRecovered',
        statistic: 'Sum',
        period: Duration.hours(1),
      }),
      {
        threshold: 3,
        description: 'Worker slots were recovered three or more times in an hour (T-702)',
      },
    );
    alarm(
      'worker-slot-lost',
      new cw.Metric({
        namespace: NS.workers,
        metricName: 'WorkerSlotLost',
        statistic: 'Sum',
        period: Duration.minutes(5),
      }),
      {
        threshold: 1,
        description: 'A worker task lost its slot lease and stopped itself (T-702)',
      },
    );
    // A run ignored its timeout's abort: its task holds the job until the run settles (T-703).
    alarm(
      'scheduler-abandoned',
      new cw.Metric({
        namespace: NS.workers,
        metricName: 'SchedulerAbandoned',
        statistic: 'Sum',
        period: Duration.minutes(15),
      }),
      {
        threshold: 1,
        description: 'A scheduled job ignored its timeout and still holds its lease (T-703)',
      },
    );
    // Per role: no scheduler of that role has checked in, so none of its jobs run or are checked.
    // A running privacy service must not hide a general service that is down (and vice versa).
    // The gmail service runs only where Gmail is configured (CO-18), so its check is expected only there.
    const roles = SCHEDULER_ROLES.filter(
      (r) => r !== 'gmail' || props.config.services.gmail !== undefined,
    );
    for (const role of roles) {
      alarm(
        `scheduler-check-missing-${role}`,
        new cw.Metric({
          namespace: NS.workers,
          metricName: 'SchedulerCheck',
          dimensionsMap: { Role: role },
          statistic: 'Sum',
          period: Duration.minutes(SCHEDULER_CHECK_MISSING_MINUTES),
        }),
        {
          threshold: 1,
          operator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
          missing: cw.TreatMissingData.BREACHING,
          description: `No ${role} scheduler check in ${String(SCHEDULER_CHECK_MISSING_MINUTES)} minutes (T-703)`,
        },
      );
    }
    // A deployed service turned a scheduled job off for missing config (the log names it): set the
    // config group or accept the gap on purpose. Deployed envs only run ENV=staging or prod.
    alarm(
      'scheduler-disabled',
      new cw.Metric({
        namespace: NS.workers,
        metricName: 'SchedulerDisabled',
        statistic: 'Sum',
        period: Duration.minutes(15),
      }),
      {
        threshold: 1,
        description: 'A scheduled job is turned off for missing config; the log names it (T-703)',
      },
    );

    alarm('outbox-dead', outboxDead, {
      threshold: OUTBOX_DEAD_ALARM_THRESHOLD,
      description: 'An outbox message went dead (T-711): requeue it from the admin console',
    });

    const senderUnavailable = new cw.Metric({
      namespace: NS.workers,
      metricName: 'NotifySenderUnavailable',
      statistic: 'Sum',
      period: Duration.minutes(5),
    });
    alarm('notify-sender-unavailable', senderUnavailable, {
      threshold: 1,
      description:
        'SES refused to send for an account or setup reason (T-717): mail is held and retried. Check the SES account status and the verified sender.',
    });

    for (const [id, metricName, description] of [
      [
        'drafted-stuck',
        'DraftedStuck',
        'An application was left drafted with nothing running (T-956): the recovery job queued it again or told the person. See docs/runbooks/drafted-recovery.md.',
      ],
      [
        'draft-prepare-failed',
        'DraftPrepareFailed',
        'A preparation failed after its retries (T-956): the application went to review unprepared. See docs/runbooks/drafted-recovery.md.',
      ],
    ] as const)
      alarm(
        id,
        new cw.Metric({
          namespace: NS.workers,
          metricName,
          statistic: 'Sum',
          period: Duration.minutes(5),
        }),
        { threshold: 1, description },
      );

    // LLM budget burn: more than the share of the monthly budget in one day means a runaway.
    const dailyLlmBudget = (config.llmMonthlyBudgetUsd * LLM_BUDGET_SHARE) / 30;
    const llmDaily = new cw.Metric({
      namespace: NS.llm,
      metricName: 'CostUsdTotal',
      statistic: 'Sum',
      period: Duration.hours(24),
    });
    alarm('llm-budget-burn', llmDaily, {
      threshold: dailyLlmBudget * 2,
      description: `LLM spend exceeded twice its daily budget share ($${dailyLlmBudget.toFixed(2)}/day)`,
    });

    // T-718: threshold and burn-rate alarms on the EMF metrics, in their own nested stack.
    const slo = new SloAlarms(this, 'Slo', { envName: config.name, topic: this.topic });
    this.sloAlarms = slo;

    const latency = props.loadBalancer.metrics.targetResponseTime({
      period: Duration.minutes(5),
      statistic: 'p95',
    });
    const search = (expression: string, label = '') =>
      new cw.MathExpression({ expression, label, period: Duration.minutes(5) });
    const inNs = (dims: string, metric: string, stat: string, period = 300) =>
      `SEARCH('{${EMF_NAMESPACE},${dims}} MetricName="${metric}"', '${stat}', ${String(period)})`;
    const target = (value: number, label: string): cw.HorizontalAnnotation => ({ value, label });
    const header = (text: string) =>
      new cw.TextWidget({ markdown: `## ${text}`, width: 24, height: 1 });

    const sloErrors = emfMetric('api.slo.requests', { dims: { status_class: '5xx' }, minutes: 5 });
    const sloTotal = emfMetric('api.slo.requests', { minutes: 5 });
    const day30 = (m: string, dims?: Readonly<Record<string, string>>) =>
      emfMetric(m, { ...(dims ? { dims } : {}), minutes: 30 * 24 * 60 });

    this.dashboard = new cw.Dashboard(this, 'Dashboard', {
      dashboardName: `autopilot-${config.name}`,
    });
    // Row 1: the SLOs (docs/runbooks/slo.md).
    this.dashboard.addWidgets(header('SLOs'));
    this.dashboard.addWidgets(
      new cw.GraphWidget({
        title: 'API availability',
        left: [
          new cw.MathExpression({
            expression: '1 - FILL(e, 0) / t',
            usingMetrics: { e: sloErrors, t: sloTotal },
            label: 'non-5xx share',
            period: Duration.minutes(5),
          }),
        ],
        leftAnnotations: [target(SLO.availabilityTarget, 'target')],
        width: 6,
      }),
      new cw.GraphWidget({
        title: 'API latency p95 (ms)',
        left: [
          emfMetric('api.slo.duration', {
            dims: { latency_class: 'standard' },
            statistic: 'p95',
            minutes: 5,
            label: 'standard',
          }),
        ],
        right: [
          emfMetric('api.slo.duration', {
            dims: { latency_class: 'llm' },
            statistic: 'p95',
            minutes: 5,
            label: 'model routes',
          }),
        ],
        leftAnnotations: [target(SLO.latencyStandardMs, 'standard target')],
        rightAnnotations: [target(SLO.latencyLlmMs, 'model target')],
        width: 6,
      }),
      new cw.SingleValueWidget({
        title: 'Availability error budget left, 30 days (%)',
        metrics: [
          new cw.MathExpression({
            expression: `100 * (1 - (FILL(e, 0) / t) / ${String(Number((1 - SLO.availabilityTarget).toFixed(6)))})`,
            usingMetrics: {
              e: day30('api.slo.requests', { status_class: '5xx' }),
              t: day30('api.slo.requests'),
            },
            label: 'budget left',
            period: Duration.days(30),
          }),
        ],
        width: 4,
      }),
      new cw.GraphWidget({
        title: 'Accept to ready for review p90 (s)',
        left: (['review', 'auto'] as const).map((lane) =>
          emfMetric('review.ready.latency', {
            dims: { lane },
            statistic: 'p90',
            minutes: 60,
            label: lane,
          }),
        ),
        leftAnnotations: [target(SLO.reviewReadyP90Seconds, 'target')],
        width: 4,
      }),
      new cw.GraphWidget({
        title: 'Board freshness (share fresh)',
        left: [emfMetric('discovery.boards_fresh_ratio', { statistic: 'Minimum', minutes: 5 })],
        leftAnnotations: [target(SLO.boardFreshGoodRatio, 'good minute')],
        width: 4,
      }),
    );
    // Row 2: the API.
    this.dashboard.addWidgets(header('API'));
    this.dashboard.addWidgets(
      new cw.GraphWidget({
        title: 'Requests by route (top 10)',
        left: [
          search(
            `SORT(${inNs('method,route,status_class', 'http.server.requests', 'Sum')}, SUM, DESC, 10)`,
          ),
        ],
        width: 6,
      }),
      new cw.GraphWidget({
        title: '5xx by route',
        left: [
          search(
            `SEARCH('{${EMF_NAMESPACE},method,route,status_class} MetricName="http.server.requests" status_class="5xx"', 'Sum', 300)`,
          ),
        ],
        width: 6,
      }),
      new cw.GraphWidget({
        title: 'p95 by route (ms, top 10)',
        left: [
          search(
            `SORT(${inNs('method,route,status_class', 'http.server.duration', 'p95')}, MAX, DESC, 10)`,
          ),
        ],
        width: 6,
      }),
      new cw.GraphWidget({
        title: 'Errors, 5xx and ALB p95 (s)',
        left: [errors, alb5xx],
        right: [latency],
        width: 6,
      }),
    );
    // Row 3: workers and the outbox.
    this.dashboard.addWidgets(header('Workers and outbox'));
    this.dashboard.addWidgets(
      new cw.GraphWidget({
        title: 'Outbox oldest due (s) and dead',
        left: [
          emfMetric('outbox.oldest_pending_seconds', { statistic: 'Maximum', label: 'oldest due' }),
        ],
        right: [emfMetric('outbox.dead', { statistic: 'Maximum', label: 'dead' })],
        leftAnnotations: [target(SLO.outboxGoodBelowSeconds, 'SLO')],
        width: 6,
      }),
      new cw.GraphWidget({
        title: 'Pending by topic',
        left: [search(inNs('topic', 'outbox.pending', 'Maximum'))],
        width: 6,
      }),
      new cw.GraphWidget({
        title: 'Deliveries by outcome',
        left: [search(inNs('outcome', 'outbox.deliveries', 'Sum'))],
        width: 6,
      }),
      new cw.GraphWidget({
        title: 'Workflow runs by outcome',
        left: [search(inNs('outcome', 'workflow.runs', 'Sum'))],
        width: 6,
      }),
    );
    // Row 4: the scheduler.
    this.dashboard.addWidgets(header('Scheduler'));
    this.dashboard.addWidgets(
      new cw.GraphWidget({
        title: 'Seconds since last good run, by job',
        left: [search(inNs('job', 'scheduler.last_ok_age_seconds', 'Maximum'))],
        width: 8,
      }),
      new cw.GraphWidget({
        title: 'Runs by job and outcome',
        left: [search(inNs('job,outcome', 'scheduler.runs', 'Sum'))],
        width: 8,
      }),
      new cw.GraphWidget({
        title: 'Job queue depth and oldest age (s)',
        left: [new cw.Metric({ namespace: NS.workers, metricName: 'Depth', statistic: 'Maximum' })],
        right: [queueAge],
        width: 8,
      }),
    );
    // Row 5: discovery and the model gateway.
    this.dashboard.addWidgets(header('Discovery and LLM'));
    this.dashboard.addWidgets(
      new cw.GraphWidget({
        title: 'Crawl budget used by host class',
        left: [
          search(
            `SEARCH('{${NS.workers},HostClass} MetricName="CrawlHostBudgetUsed"', 'Maximum', 3600)`,
          ),
        ],
        width: 6,
      }),
      new cw.GraphWidget({
        title: 'LLM cost per route (USD per day)',
        left: [
          new cw.MathExpression({
            expression: `SEARCH('{${NS.llm},Route} MetricName="CostUsd"', 'Sum', 86400)`,
            label: '',
            period: Duration.days(1),
          }),
        ],
        width: 6,
      }),
      new cw.GraphWidget({
        title: 'Model calls by outcome',
        left: [search(inNs('outcome', 'llm.calls', 'Sum'))],
        width: 6,
      }),
      new cw.GraphWidget({
        title: 'Application funnel (transitions by state)',
        left: [
          new cw.MathExpression({
            expression: `SEARCH('{${NS.funnel},ToState} MetricName="Transitions"', 'Sum', 3600)`,
            label: '',
            period: Duration.hours(1),
          }),
        ],
        width: 6,
      }),
    );
    // T-936: the phone's crash-free sessions, cold start, slow screens and failed calls.
    this.dashboard.addWidgets(header('Phone app'));
    this.dashboard.addWidgets(...mobileHealthWidgets());
    // Row 6: every alarm in this construct, not only the security ones.
    this.dashboard.addWidgets(header('Alarms'));
    this.dashboard.addWidgets(
      new cw.AlarmStatusWidget({
        title: 'Security, platform and SLO alarms',
        alarms: [...platformAlarms, ...slo.alarms],
        width: 24,
      }),
    );
  }
}

function elbv2Code5xx(): elbv2.HttpCodeElb {
  return elbv2.HttpCodeElb.ELB_5XX_COUNT;
}
