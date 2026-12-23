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
  CRAWL_BUDGET_USED_ALARM_RATIO,
  ERROR_RATE_THRESHOLD,
  LLM_BUDGET_SHARE,
  METRIC_EVENTS,
  OUTBOX_DEAD_ALARM_THRESHOLD,
  QUEUE_STUCK_SECONDS,
  SECURITY_ALERTS,
  metricFilterPattern,
  SCHEDULER_CHECK_MISSING_MINUTES,
  SCHEDULER_ROLES,
} from '@autopilot/observability/alert-rules';
import type { EnvConfig } from '../config.js';

export interface ObservabilityProps {
  readonly config: EnvConfig;
  readonly key: kms.IKey;
  readonly logGroups: readonly logs.ILogGroup[];
  /**
   * The worker log groups (general and privacy). Events only workers log (scheduler, outbox) get
   * their metric filters here alone: the platform stack is near CloudFormation's 500 resource cap.
   */
  readonly workerLogGroups: readonly logs.ILogGroup[];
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
      } = {},
    ): void => {
      (extra.workersOnly ? props.workerLogGroups : props.logGroups).forEach((group, i) => {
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
      { workersOnly: true },
    );
    filter(
      'CrawlHostBudgetUsed',
      metricFilterPattern(METRIC_EVENTS.crawlHostBudgetUsed),
      NS.workers,
      'CrawlHostBudgetUsed',
      { metricValue: '$.ratio', dimensions: { HostClass: '$.hostClass' }, workersOnly: true },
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

    const queueAge = new cw.Metric({
      namespace: NS.workers,
      metricName: 'OldestAgeSeconds',
      statistic: 'Maximum',
      period: Duration.minutes(5),
    });
    alarm('queue-stuck', queueAge, {
      threshold: QUEUE_STUCK_SECONDS,
      periods: 2,
      description: 'The oldest queued job has waited too long (queue stuck)',
    });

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
    for (const role of SCHEDULER_ROLES) {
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

    // LLM budget burn: more than the share of the monthly budget in one day means a runaway.
    const dailyLlmBudget = (config.monthlyBudgetUsd * LLM_BUDGET_SHARE) / 30;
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

    const latency = props.loadBalancer.metrics.targetResponseTime({
      period: Duration.minutes(5),
      statistic: 'p95',
    });
    this.dashboard = new cw.Dashboard(this, 'Dashboard', {
      dashboardName: `autopilot-${config.name}`,
    });
    this.dashboard.addWidgets(
      new cw.GraphWidget({ title: 'API latency p95 (s)', left: [latency], width: 8 }),
      new cw.GraphWidget({
        title: 'Worker queue depth and oldest age (s)',
        left: [new cw.Metric({ namespace: NS.workers, metricName: 'Depth', statistic: 'Maximum' })],
        right: [queueAge],
        width: 8,
      }),
      new cw.GraphWidget({ title: 'Errors and 5xx', left: [errors, alb5xx], width: 8 }),
    );
    this.dashboard.addWidgets(
      new cw.GraphWidget({
        title: 'LLM cost per route (USD per day)',
        left: [
          new cw.MathExpression({
            expression: `SEARCH('{${NS.llm},Route} MetricName="CostUsd"', 'Sum', 86400)`,
            label: '',
            period: Duration.days(1),
          }),
        ],
        width: 12,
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
        width: 12,
      }),
    );
    this.dashboard.addWidgets(
      new cw.AlarmStatusWidget({
        title: 'Security and platform alarms',
        alarms: securityAlarms,
        width: 24,
      }),
    );
  }
}

function elbv2Code5xx(): elbv2.HttpCodeElb {
  return elbv2.HttpCodeElb.ELB_5XX_COUNT;
}
