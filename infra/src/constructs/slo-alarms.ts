/**
 * T-718 §5 and §6: the threshold alarms on the EMF metrics, the multi-window burn-rate composites
 * for the ratio SLOs, and the six-row dashboard. Everything reads constants from alert-rules.ts,
 * so the alarms, the dashboard and docs/runbooks/slo.md share one definition.
 *
 * The alarms live in their own nested stack (the platform stack sits near CloudFormation's 500
 * resource cap; #337). There are no metric filters here: EMF metrics need none (D1).
 */
import { Duration, NestedStack } from 'aws-cdk-lib';
import * as cw from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import type * as sns from 'aws-cdk-lib/aws-sns';
import { Construct } from 'constructs';
import { modelBudgetAlarms } from './model-budget-alarms.js';
import {
  BURN_WINDOWS,
  EMF_NAMESPACE,
  MOBILE_HEALTH,
  OPS_ALARMS,
  PROCESSING_LAG,
  PROCESSING_LAG_STAGES,
  SLO,
  badMinutesAt,
} from '@autopilot/observability/alert-rules';

import { crawlAlarms } from './crawl-alarms.js';

export interface SloAlarmsProps {
  readonly envName: string;
  readonly topic: sns.ITopic;
}

const RUNBOOK = 'docs/runbooks/slo.md';

type Dims = Readonly<Record<string, string>>;

/** An EMF metric: the instrument name, with its attribute dimensions. */
export function emfMetric(
  metricName: string,
  p: { dims?: Dims; statistic?: string; minutes?: number; label?: string } = {},
): cw.Metric {
  return new cw.Metric({
    namespace: EMF_NAMESPACE,
    metricName,
    ...(p.dims ? { dimensionsMap: { ...p.dims } } : {}),
    statistic: p.statistic ?? 'Sum',
    period: Duration.minutes(p.minutes ?? 1),
    ...(p.label ? { label: p.label } : {}),
  });
}

export class SloAlarms extends Construct {
  public readonly stack: NestedStack;
  /** Every alarm and composite here, for the alarm status widget. */
  public readonly alarms: cw.IAlarm[] = [];

  constructor(scope: Construct, id: string, props: SloAlarmsProps) {
    super(scope, id);
    this.stack = new NestedStack(this, 'SloAlarms');
    const action = new cwActions.SnsAction(props.topic);
    const name = (alarmId: string) => `autopilot-${props.envName}-${alarmId}`;
    const describe = (alarmId: string, text: string) => `${text}. Runbook: ${RUNBOOK}#${alarmId}`;

    const alarm = (
      alarmId: string,
      metric: cw.IMetric,
      p: {
        threshold: number;
        periods?: number;
        datapoints?: number;
        description: string;
        operator?: cw.ComparisonOperator;
        missing?: cw.TreatMissingData;
        /** Child alarms of a composite do not notify on their own. */
        notify?: boolean;
        /** T-828: a new alarm ships switched off and is turned on two days after the part that feeds it is live. */
        actionsEnabled?: boolean;
      },
    ): cw.Alarm => {
      const a = new cw.Alarm(this.stack, alarmId, {
        alarmName: name(alarmId),
        alarmDescription: describe(alarmId.replace(/-(long|short)$/, ''), p.description),
        metric,
        threshold: p.threshold,
        evaluationPeriods: p.periods ?? 1,
        ...(p.datapoints === undefined ? {} : { datapointsToAlarm: p.datapoints }),
        comparisonOperator: p.operator ?? cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: p.missing ?? cw.TreatMissingData.NOT_BREACHING,
        ...(p.actionsEnabled === undefined ? {} : { actionsEnabled: p.actionsEnabled }),
      });
      if (p.notify !== false) {
        a.addAlarmAction(action);
        this.alarms.push(a);
      }
      return a;
    };

    // §5.1 threshold alarms.
    alarm('outbox-lag', emfMetric('outbox.oldest_pending_seconds', { statistic: 'Maximum' }), {
      threshold: OPS_ALARMS.outboxLagSeconds,
      periods: OPS_ALARMS.outboxLagMinutes,
      datapoints: OPS_ALARMS.outboxLagMinutes,
      description: `The oldest due outbox row has waited ${String(OPS_ALARMS.outboxLagSeconds)} s or more for ${String(OPS_ALARMS.outboxLagMinutes)} minutes`,
    });
    // Condition 3: the snapshot always reports a value, so no data means the job stopped.
    alarm(
      'ops-snapshot-missing',
      emfMetric('outbox.oldest_pending_seconds', {
        statistic: 'SampleCount',
        minutes: OPS_ALARMS.snapshotMissingMinutes,
      }),
      {
        threshold: 1,
        operator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
        missing: cw.TreatMissingData.BREACHING,
        description: `No ops.metrics_snapshot data for ${String(OPS_ALARMS.snapshotMissingMinutes)} minutes: the dashboard gauges and the outbox and board SLOs are blind`,
      },
    );
    alarm(
      'board-freshness-low',
      emfMetric('discovery.boards_fresh_ratio', { statistic: 'Maximum', minutes: 5 }),
      {
        threshold: OPS_ALARMS.boardFreshMin,
        periods: OPS_ALARMS.boardFreshMinutes / 5,
        datapoints: OPS_ALARMS.boardFreshMinutes / 5,
        operator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
        description: `Under ${String(OPS_ALARMS.boardFreshMin * 100)}% of active boards are fresh for ${String(OPS_ALARMS.boardFreshMinutes)} minutes`,
      },
    );
    alarm(
      'review-backlog-old',
      emfMetric('review.backlog_oldest_seconds', { statistic: 'Minimum', minutes: 5 }),
      {
        threshold: OPS_ALARMS.reviewBacklogSeconds,
        periods: OPS_ALARMS.reviewBacklogMinutes / 5,
        datapoints: OPS_ALARMS.reviewBacklogMinutes / 5,
        description: `An application has waited in queued or drafting for ${String(OPS_ALARMS.reviewBacklogSeconds / 60)} minutes or more, for ${String(OPS_ALARMS.reviewBacklogMinutes)} minutes`,
      },
    );
    alarm(
      'staff-queue-overdue',
      emfMetric('staff.queue_overdue_kinds', { statistic: 'Minimum', minutes: 5 }),
      {
        threshold: 1,
        periods: OPS_ALARMS.staffQueueOverdueMinutes / 5,
        datapoints: OPS_ALARMS.staffQueueOverdueMinutes / 5,
        description: `A staff work queue item has waited past its promised time, for ${String(OPS_ALARMS.staffQueueOverdueMinutes)} minutes. Open /queue in the admin console`,
      },
    );
    // A ticket, not a page: something is due within a day, so it is heard of before a promise is missed.
    alarm(
      'staff-queue-due-soon',
      emfMetric('staff.queue_due_soon_kinds', { statistic: 'Minimum', minutes: 5 }),
      {
        threshold: 1,
        periods: OPS_ALARMS.staffQueueOverdueMinutes / 5,
        datapoints: OPS_ALARMS.staffQueueOverdueMinutes / 5,
        description: `A staff work queue item is due within 24 hours (ticket), for ${String(OPS_ALARMS.staffQueueOverdueMinutes)} minutes. Open /queue in the admin console`,
      },
    );
    // T-824: one per step after the crawl. The gauge reads 0 when nothing waits.
    for (const stage of PROCESSING_LAG_STAGES) {
      const { seconds, minutes } = PROCESSING_LAG[stage];
      const period = minutes > 60 ? 60 : 5;
      alarm(
        `processing-lag-${stage}`,
        emfMetric('processing.oldest_waiting_seconds', {
          dims: { stage },
          statistic: 'Minimum',
          minutes: period,
        }),
        {
          threshold: seconds,
          periods: minutes / period,
          datapoints: minutes / period,
          description: `A stored job has waited ${String(seconds / 3_600)} h or more at the ${stage} step, for ${String(minutes)} minutes`,
        },
      );
    }
    crawlAlarms(alarm, emfMetric);
    alarm(
      'workflow-failures',
      emfMetric('workflow.runs', {
        dims: { outcome: 'failed' },
        minutes: OPS_ALARMS.workflowFailuresMinutes,
      }),
      {
        threshold: OPS_ALARMS.workflowFailures,
        description: `${String(OPS_ALARMS.workflowFailures)} or more workflow runs failed in ${String(OPS_ALARMS.workflowFailuresMinutes)} minutes`,
      },
    );
    modelBudgetAlarms(alarm, emfMetric);
    alarm(
      'scan-failures',
      emfMetric('files.scans', {
        dims: { outcome: 'error' },
        minutes: OPS_ALARMS.scanFailuresMinutes,
      }),
      {
        threshold: OPS_ALARMS.scanFailures,
        description: `${String(OPS_ALARMS.scanFailures)} or more upload scan attempts failed in ${String(OPS_ALARMS.scanFailuresMinutes)} minutes: new uploads stay pending`,
      },
    );
    // Missing data breaches, like ops-snapshot-missing: a stopped poller must not hide old
    // signatures. Three 5-minute periods let a cold clamd finish loading its database first.
    alarm(
      'scanner-signature-stale',
      emfMetric('scanner.signature_age_seconds', { statistic: 'Maximum', minutes: 5 }),
      {
        threshold: OPS_ALARMS.scannerSignatureStaleSeconds,
        periods: 3,
        datapoints: 3,
        operator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
        missing: cw.TreatMissingData.BREACHING,
        description:
          'The scanner signature database is more than 24 hours old, unreadable, or not reported for 15 minutes',
      },
    );
    // T-804: a blocked script in production is an attack or our own regression, so a sustained rate
    // of CSP violation reports pages someone. Quiet pages report nothing, so no data is fine.
    alarm(
      'csp-violations-sustained',
      emfMetric('web.csp.violations', { minutes: OPS_ALARMS.cspViolationsPeriodMinutes }),
      {
        threshold: OPS_ALARMS.cspViolations,
        periods: OPS_ALARMS.cspViolationsPeriods,
        datapoints: OPS_ALARMS.cspViolationsPeriods,
        description: `Browsers reported ${String(OPS_ALARMS.cspViolations)} or more CSP violations in each of ${String(OPS_ALARMS.cspViolationsPeriods)} periods of ${String(OPS_ALARMS.cspViolationsPeriodMinutes)} minutes`,
      },
    );
    // T-817: the web server answers 5% or more of its requests with an error. Below 20 requests a
    // period the rate is 0, so one failure on a quiet site pages nobody.
    alarm(
      'web-error-rate',
      new cw.MathExpression({
        expression: `IF(t >= ${String(OPS_ALARMS.webErrorRateMinRequests)}, FILL(e, 0) / t, 0)`,
        usingMetrics: {
          e: emfMetric('web.request.errors', { minutes: OPS_ALARMS.webErrorRatePeriodMinutes }),
          t: emfMetric('web.requests', { minutes: OPS_ALARMS.webErrorRatePeriodMinutes }),
        },
        period: Duration.minutes(OPS_ALARMS.webErrorRatePeriodMinutes),
        label: 'web error rate',
      }),
      {
        threshold: OPS_ALARMS.webErrorRate,
        periods: OPS_ALARMS.webErrorRatePeriods,
        datapoints: OPS_ALARMS.webErrorRatePeriods,
        description: `The web server answered ${String(OPS_ALARMS.webErrorRate * 100)}% or more of its requests with an error in each of ${String(OPS_ALARMS.webErrorRatePeriods)} periods of ${String(OPS_ALARMS.webErrorRatePeriodMinutes)} minutes`,
      },
    );
    // T-936 §5: the phone's crash-free sessions and cold start, per platform. Below the minimum
    // sessions a window counts as crash-free (1), so one crash on a quiet night never pages.
    const crashFree = (platform: string, minutes: number, minSessions: number) =>
      new cw.MathExpression({
        expression: `IF(s >= ${String(minSessions)}, 1 - FILL(c, 0) / s, 1)`,
        usingMetrics: {
          c: emfMetric('mobile.crashes', { dims: { platform, crash_kind: 'js_fatal' }, minutes }),
          s: emfMetric('mobile.sessions', { dims: { platform }, minutes }),
        },
        period: Duration.minutes(minutes),
        label: `${platform} crash-free sessions`,
      });
    for (const platform of MOBILE_HEALTH.platforms) {
      alarm(
        `mobile-crash-loop-${platform}`,
        crashFree(platform, MOBILE_HEALTH.crashLoopMinutes, MOBILE_HEALTH.crashLoopMinSessions),
        {
          threshold: MOBILE_HEALTH.crashLoopBelow,
          operator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
          description: `Page: ${platform} crash-free sessions are under ${String(MOBILE_HEALTH.crashLoopBelow * 100)}% over ${String(MOBILE_HEALTH.crashLoopMinutes)} minutes (at least ${String(MOBILE_HEALTH.crashLoopMinSessions)} sessions)`,
        },
      );
      alarm(
        `mobile-crash-free-${platform}`,
        crashFree(platform, MOBILE_HEALTH.crashFreeMinutes, MOBILE_HEALTH.crashFreeMinSessions),
        {
          threshold: MOBILE_HEALTH.crashFreeTarget,
          operator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
          description: `Ticket: ${platform} crash-free sessions are under ${String(MOBILE_HEALTH.crashFreeTarget * 100)}% over 24 hours (at least ${String(MOBILE_HEALTH.crashFreeMinSessions)} sessions)`,
        },
      );
      alarm(
        `mobile-cold-start-${platform}`,
        emfMetric('mobile.cold_start', {
          dims: { platform },
          statistic: 'p95',
          minutes: MOBILE_HEALTH.coldStartPeriodMinutes,
        }),
        {
          threshold: MOBILE_HEALTH.coldStartP95Ms,
          periods: MOBILE_HEALTH.coldStartPeriods,
          datapoints: MOBILE_HEALTH.coldStartDatapoints,
          operator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
          description: `Ticket: ${platform} cold start p95 is over ${String(MOBILE_HEALTH.coldStartP95Ms)} ms in ${String(MOBILE_HEALTH.coldStartDatapoints)} of ${String(MOBILE_HEALTH.coldStartPeriods)} hours`,
        },
      );
    }

    // §5.2 latency SLOs: p95 over target in 3 of 5 one-minute periods (no burn rate).
    for (const [cls, target] of [
      ['standard', SLO.latencyStandardMs],
      ['llm', SLO.latencyLlmMs],
    ] as const) {
      alarm(
        `api-latency-${cls}`,
        emfMetric('api.slo.duration', { dims: { latency_class: cls }, statistic: 'p95' }),
        {
          threshold: target,
          periods: 5,
          datapoints: 3,
          operator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
          description: `API p95 for ${cls} routes is over ${String(target)} ms in 3 of 5 minutes`,
        },
      );
    }

    // §5.2 burn rates: for each ratio SLO and severity, a long and a short window, and a
    // composite that fires only when both burn.
    const burn = (
      slo: string,
      severity: string,
      text: string,
      child: (window: 'long' | 'short', minutes: number, rate: number) => cw.Alarm,
      w: (typeof BURN_WINDOWS)[number],
    ) => {
      const id = `slo-${slo}-burn-${severity}`;
      const composite = new cw.CompositeAlarm(this.stack, id, {
        compositeAlarmName: name(id),
        alarmDescription: describe(
          id,
          `${text}: the error budget is burning at ${String(w.burn)}x over ${String(w.longMinutes)} and ${String(w.shortMinutes)} minutes (${severity})`,
        ),
        alarmRule: cw.AlarmRule.allOf(
          cw.AlarmRule.fromAlarm(child('long', w.longMinutes, w.burn), cw.AlarmState.ALARM),
          cw.AlarmRule.fromAlarm(child('short', w.shortMinutes, w.burn), cw.AlarmState.ALARM),
        ),
      });
      composite.addAlarmAction(action);
      this.alarms.push(composite);
    };
    for (const w of BURN_WINDOWS) {
      burn(
        'availability',
        w.severity,
        'API availability',
        (win, minutes, rate) =>
          alarm(
            `slo-availability-burn-${w.severity}-${win}`,
            new cw.MathExpression({
              // Low traffic: under the minimum, the share is 0, so a lone 5xx never pages.
              expression: `IF(t >= ${String(SLO.availabilityMinRequests)}, FILL(e, 0) / t, 0)`,
              usingMetrics: {
                e: emfMetric('api.slo.requests', { dims: { status_class: '5xx' }, minutes }),
                t: emfMetric('api.slo.requests', { minutes }),
              },
              period: Duration.minutes(minutes),
              label: '5xx share',
            }),
            {
              threshold: Number((rate * (1 - SLO.availabilityTarget)).toFixed(6)),
              notify: false,
              description: `5xx share over ${String(minutes)} minutes`,
            },
          ),
        w,
      );
      burn(
        'outbox',
        w.severity,
        'Outbox delivery',
        (win, minutes, rate) =>
          alarm(
            `slo-outbox-burn-${w.severity}-${win}`,
            emfMetric('outbox.oldest_pending_seconds', { statistic: 'Maximum' }),
            {
              threshold: SLO.outboxGoodBelowSeconds,
              periods: minutes,
              datapoints: badMinutesAt(rate, SLO.outboxTarget, minutes),
              notify: false,
              description: `Minutes with outbox lag of ${String(SLO.outboxGoodBelowSeconds)} s or more, over ${String(minutes)} minutes`,
            },
          ),
        w,
      );
      burn(
        'board-freshness',
        w.severity,
        'Board freshness',
        (win, minutes, rate) =>
          alarm(
            `slo-board-freshness-burn-${w.severity}-${win}`,
            emfMetric('discovery.boards_fresh_ratio', { statistic: 'Minimum' }),
            {
              threshold: SLO.boardFreshGoodRatio,
              periods: minutes,
              datapoints: badMinutesAt(rate, SLO.boardFreshTarget, minutes),
              operator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
              notify: false,
              description: `Minutes with under ${String(SLO.boardFreshGoodRatio * 100)}% fresh boards, over ${String(minutes)} minutes`,
            },
          ),
        w,
      );
    }
  }
}
