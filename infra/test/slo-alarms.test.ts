/**
 * T-718 §5, §6 and §7 (infra synth): every threshold alarm exists with its threshold, periods and
 * missing-data rule; each burn-rate composite needs both of its windows, and only the composite
 * notifies; the dashboard has its six rows; no metric filter reads an instrument metric (D1); and
 * docs/runbooks/slo.md has a line for every alarm.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  BURN_SLOS,
  BURN_WINDOWS,
  EMF_DIMENSION_SETS,
  EMF_NAMESPACE,
  MOBILE_ALARM_IDS,
  MOBILE_HEALTH,
  OPS_ALARMS,
  PROCESSING_LAG,
  PROCESSING_LAG_STAGES,
  SLO,
  CRAWL_ALARM_IDS,
  CRAWL_MEASURES,
  T718_ALARM_IDS,
  badMinutesAt,
} from '@autopilot/observability/alert-rules';
import { STAFF_TASK_KINDS } from '@autopilot/contracts';
import type { Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { build, nestedStacks } from './helpers.js';

type Props = Record<string, unknown>;

describe('T-718 SLO alarms and dashboard', { timeout: 60_000 }, () => {
  const platform = build().stacks.dev.platform;
  const nested = nestedStacks(platform);
  const sloStack = nested.find((n) => n.node.path.endsWith('/SloAlarms'));
  const all = [platform, ...nested].map((s) => Template.fromStack(s));
  const resources = (type: string) =>
    all.flatMap((t) =>
      Object.values(t.findResources(type)).map((r) => (r as { Properties: Props }).Properties),
    );
  const alarms = resources('AWS::CloudWatch::Alarm');
  const composites = resources('AWS::CloudWatch::CompositeAlarm');
  const byName = (id: string) =>
    [...alarms, ...composites].find((a) => {
      const n = JSON.stringify(a['AlarmName']);
      return n.includes(`autopilot-dev-${id}"`) || n.includes(`-${id}"`);
    });
  const named = (id: string) => alarms.find((a) => a['AlarmName'] === `autopilot-dev-${id}`);

  it('T-860 AC 4: the due-within-24-hours alarm clears by itself, and neither queue alarm names a kind, count, company or person', () => {
    const overdue = named('staff-queue-overdue');
    const dueSoon = named('staff-queue-due-soon');
    expect(overdue).toMatchObject({ MetricName: 'staff.queue_overdue_kinds', Threshold: 1 });
    expect(dueSoon).toMatchObject({
      MetricName: 'staff.queue_due_soon_kinds',
      Threshold: 1,
      ComparisonOperator: 'GreaterThanOrEqualToThreshold',
      TreatMissingData: 'notBreaching',
    });
    expect(String(dueSoon?.['AlarmDescription'])).toContain('(ticket)');
    expect(dueSoon?.['Dimensions']).toBeUndefined();
    expect(overdue?.['Dimensions']).toBeUndefined();
    for (const a of [overdue, dueSoon]) {
      const text = String(a?.['AlarmDescription']);
      expect(text).toContain('/queue');
      for (const k of STAFF_TASK_KINDS) expect(text).not.toContain(k.kind);
      // The only numbers are the minutes it held and the 24 hours of the promise window.
      const numbers = text.match(/\d+/g) ?? [];
      for (const n of numbers)
        expect([String(OPS_ALARMS.staffQueueOverdueMinutes), '24']).toContain(n);
    }
  });

  it('T-828 AC 3: every crawl alarm is deployed switched off, with the numbers of CRAWL_MEASURES', () => {
    const m = CRAWL_MEASURES;
    const thresholds: Record<string, number> = {
      'crawl-coverage-greenhouse': m.coverage.alarmBelow,
      'crawl-coverage-drop-greenhouse': -m.coverage.alarmDropPoints,
      'crawl-listed-drop-greenhouse': m.listedDrop.alarmBelow,
      'crawl-freshness-greenhouse': m.freshness.alarmBelow,
      'crawl-freshness-jsonld': m.freshness.jsonldAlarmBelow,
      'crawl-searchable-greenhouse': m.searchable.alarmBelow,
      'crawl-closed-greenhouse': m.closed.alarmBelow,
      'crawl-stale-host': m.staleHost.alarmAt,
    };
    for (const id of CRAWL_ALARM_IDS) {
      const a = named(id);
      expect(a, id).toBeDefined();
      expect(a?.['ActionsEnabled'], id).toBe(false);
    }
    for (const [id, threshold] of Object.entries(thresholds))
      expect(named(id)?.['Threshold'], id).toBe(threshold);
    expect(named('crawl-closed-greenhouse')?.['EvaluationPeriods']).toBe(m.closed.periods);
    const doc = readFileSync(
      fileURLToPath(new URL('../../docs/runbooks/crawl.md', import.meta.url)),
      'utf8',
    );
    for (const id of CRAWL_ALARM_IDS.filter(
      (x) => x.endsWith('greenhouse') || x.endsWith('stale-host'),
    ))
      expect(doc, id).toContain(id.replace('greenhouse', '<system>'));
  });

  it('puts the T-718 alarms in their own nested stack', () => {
    expect(sloStack).toBeDefined();
    const t = Template.fromStack(sloStack as Stack);
    const n =
      Object.keys(t.findResources('AWS::CloudWatch::Alarm')).length +
      Object.keys(t.findResources('AWS::CloudWatch::CompositeAlarm')).length;
    const single = 17 + PROCESSING_LAG_STAGES.length + MOBILE_ALARM_IDS.length;
    expect(n).toBe(single + CRAWL_ALARM_IDS.length + BURN_SLOS.length * BURN_WINDOWS.length * 3);
  });

  type MathAlarm = {
    Threshold: number;
    ComparisonOperator: string;
    EvaluationPeriods: number;
    TreatMissingData?: string;
    Metrics: {
      Id: string;
      Expression?: string;
      MetricStat?: { Metric: { MetricName: string; Dimensions: unknown[] }; Period: number };
    }[];
  };
  it.each(MOBILE_HEALTH.platforms)(
    'T-936 §5: %s has the crash-loop page and crash-free ticket on js_fatal over sessions, with a minimum',
    (platform) => {
      for (const [id, below, minutes, min] of [
        [
          'crash-loop',
          MOBILE_HEALTH.crashLoopBelow,
          MOBILE_HEALTH.crashLoopMinutes,
          MOBILE_HEALTH.crashLoopMinSessions,
        ],
        [
          'crash-free',
          MOBILE_HEALTH.crashFreeTarget,
          MOBILE_HEALTH.crashFreeMinutes,
          MOBILE_HEALTH.crashFreeMinSessions,
        ],
      ] as const) {
        const a = named(`mobile-${id}-${platform}`) as MathAlarm;
        expect(a, id).toMatchObject({ Threshold: below, ComparisonOperator: 'LessThanThreshold' });
        const expr = a.Metrics.find((m) => m.Expression !== undefined);
        expect(expr?.Expression).toBe(`IF(s >= ${String(min)}, 1 - FILL(c, 0) / s, 1)`);
        const stat = (mid: string) => a.Metrics.find((m) => m.Id === mid)?.MetricStat;
        expect(stat('c')?.Metric).toMatchObject({
          MetricName: 'mobile.crashes',
          Dimensions: expect.arrayContaining([
            { Name: 'platform', Value: platform },
            { Name: 'crash_kind', Value: 'js_fatal' },
          ]) as unknown,
        });
        expect(stat('s')?.Metric).toMatchObject({
          MetricName: 'mobile.sessions',
          Dimensions: [{ Name: 'platform', Value: platform }],
        });
        expect(stat('c')?.Period).toBe(minutes * 60);
      }
    },
  );

  it.each(MOBILE_HEALTH.platforms)(
    'T-936 §5: %s cold start p95 alarms in 3 of 5 hours',
    (platform) => {
      expect(named(`mobile-cold-start-${platform}`)).toMatchObject({
        Namespace: EMF_NAMESPACE,
        MetricName: 'mobile.cold_start',
        ExtendedStatistic: 'p95',
        Period: MOBILE_HEALTH.coldStartPeriodMinutes * 60,
        Threshold: MOBILE_HEALTH.coldStartP95Ms,
        EvaluationPeriods: MOBILE_HEALTH.coldStartPeriods,
        DatapointsToAlarm: MOBILE_HEALTH.coldStartDatapoints,
        ComparisonOperator: 'GreaterThanThreshold',
      });
    },
  );

  it('has the CSP violation alarm on the reported rate, and no data is not an alarm (T-804)', () => {
    expect(named('csp-violations-sustained')).toMatchObject({
      Namespace: EMF_NAMESPACE,
      MetricName: 'web.csp.violations',
      Statistic: 'Sum',
      Period: OPS_ALARMS.cspViolationsPeriodMinutes * 60,
      Threshold: OPS_ALARMS.cspViolations,
      EvaluationPeriods: OPS_ALARMS.cspViolationsPeriods,
      DatapointsToAlarm: OPS_ALARMS.cspViolationsPeriods,
      TreatMissingData: 'notBreaching',
    });
  });

  it.each(PROCESSING_LAG_STAGES)(
    'T-824 AC 4: the %s step after the crawl alarms when its oldest job waits too long',
    (stage) => {
      expect(named(`processing-lag-${stage}`)).toMatchObject({
        Namespace: EMF_NAMESPACE,
        MetricName: 'processing.oldest_waiting_seconds',
        Dimensions: [{ Name: 'stage', Value: stage }],
        Threshold: PROCESSING_LAG[stage].seconds,
        TreatMissingData: 'notBreaching',
      });
    },
  );

  it('T-817 AC 3: has the web error-rate alarm on errors over requests, quiet periods count as 0', () => {
    const alarm = named('web-error-rate') as {
      Threshold: number;
      EvaluationPeriods: number;
      DatapointsToAlarm: number;
      Metrics: {
        Id: string;
        Expression?: string;
        MetricStat?: { Metric: { MetricName: string } };
      }[];
    };
    expect(alarm).toMatchObject({
      Threshold: OPS_ALARMS.webErrorRate,
      EvaluationPeriods: OPS_ALARMS.webErrorRatePeriods,
      DatapointsToAlarm: OPS_ALARMS.webErrorRatePeriods,
    });
    const names = alarm.Metrics.flatMap((m) =>
      m.MetricStat ? [m.MetricStat.Metric.MetricName] : [],
    );
    expect(names.sort()).toEqual(['web.request.errors', 'web.requests']);
    expect(alarm.Metrics.find((m) => m.Expression)?.Expression).toContain(
      `t >= ${String(OPS_ALARMS.webErrorRateMinRequests)}`,
    );
  });

  it('has each §5.1 threshold alarm with its rule', () => {
    expect(named('outbox-lag')).toMatchObject({
      Namespace: EMF_NAMESPACE,
      MetricName: 'outbox.oldest_pending_seconds',
      Statistic: 'Maximum',
      Period: 60,
      Threshold: OPS_ALARMS.outboxLagSeconds,
      EvaluationPeriods: 3,
      DatapointsToAlarm: 3,
      TreatMissingData: 'notBreaching',
    });
    expect(named('ops-snapshot-missing')).toMatchObject({
      MetricName: 'outbox.oldest_pending_seconds',
      Statistic: 'SampleCount',
      Period: OPS_ALARMS.snapshotMissingMinutes * 60,
      ComparisonOperator: 'LessThanThreshold',
      Threshold: 1,
      TreatMissingData: 'breaching',
    });
    expect(named('board-freshness-low')).toMatchObject({
      MetricName: 'discovery.boards_fresh_ratio',
      ComparisonOperator: 'LessThanThreshold',
      Threshold: OPS_ALARMS.boardFreshMin,
      Period: 300,
      EvaluationPeriods: 6,
    });
    expect(named('review-backlog-old')).toMatchObject({
      MetricName: 'review.backlog_oldest_seconds',
      Threshold: OPS_ALARMS.reviewBacklogSeconds,
      Period: 300,
      EvaluationPeriods: 3,
    });
    expect(named('workflow-failures')).toMatchObject({
      MetricName: 'workflow.runs',
      Dimensions: [{ Name: 'outcome', Value: 'failed' }],
      Period: OPS_ALARMS.workflowFailuresMinutes * 60,
      Threshold: OPS_ALARMS.workflowFailures,
    });
    expect(named('llm-refusals-high')).toMatchObject({
      MetricName: 'llm.calls',
      Dimensions: [{ Name: 'outcome', Value: 'budget_refused' }],
      Period: 3600,
      Threshold: OPS_ALARMS.llmBudgetRefusals,
    });
    // T-863: the first refusal for the visitors' pot alarms.
    expect(named('start-guest-pot-empty')).toMatchObject({
      MetricName: 'start.model_refused',
      Dimensions: [{ Name: 'outcome', Value: 'pot' }],
      Period: OPS_ALARMS.guestPotMinutes * 60,
      Threshold: 1,
    });
    // T-1014: three boards in a day that refuse our mail domain.
    expect(named('mail-domain-refused')).toMatchObject({
      MetricName: 'mail.address_refused',
      Dimensions: [{ Name: 'outcome', Value: 'application' }],
      Period: 86_400,
      Threshold: 3,
    });
    expect(named('llm-budget-near-limit')).toMatchObject({
      MetricName: 'llm.budget.near_limit',
      Period: OPS_ALARMS.llmBudgetNearLimitMinutes * 60,
      Threshold: OPS_ALARMS.llmBudgetNearLimit,
    });
    for (const [cls, ms] of [
      ['standard', SLO.latencyStandardMs],
      ['llm', SLO.latencyLlmMs],
    ] as const)
      expect(named(`api-latency-${cls}`)).toMatchObject({
        MetricName: 'api.slo.duration',
        Dimensions: [{ Name: 'latency_class', Value: cls }],
        ExtendedStatistic: 'p95',
        Threshold: ms,
        EvaluationPeriods: 5,
        DatapointsToAlarm: 3,
      });
  });

  it('each burn-rate composite needs both windows, and only the composite notifies', () => {
    for (const slo of BURN_SLOS)
      for (const w of BURN_WINDOWS) {
        const id = `slo-${slo}-burn-${w.severity}`;
        const c = composites.find((a) => a['AlarmName'] === `autopilot-dev-${id}`);
        expect(c, id).toBeDefined();
        // The rule references the two window alarms by logical id (Fn::GetAtt Arn).
        const rule = JSON.stringify(c?.['AlarmRule']).toLowerCase();
        const logical = id.replace(/-/g, '');
        expect(rule).toContain(`${logical}long`);
        expect(rule).toContain(`${logical}short`);
        expect(rule).toContain(' and ');
        expect(c?.['AlarmActions']).toHaveLength(1);
        for (const win of ['long', 'short'] as const) {
          const child = named(`${id}-${win}`);
          expect(child, `${id}-${win}`).toBeDefined();
          expect(child?.['AlarmActions'] ?? []).toEqual([]);
        }
      }
    // Per-minute SLOs: the bad-minute count at each burn rate (condition 7: 1 of 5 is one minute).
    const fast = BURN_WINDOWS[0];
    expect(named('slo-outbox-burn-page-short')).toMatchObject({
      EvaluationPeriods: fast.shortMinutes,
      DatapointsToAlarm: badMinutesAt(fast.burn, SLO.outboxTarget, fast.shortMinutes),
    });
    expect(badMinutesAt(fast.burn, SLO.outboxTarget, fast.shortMinutes)).toBe(1);
    expect(named('slo-outbox-burn-ticket-long')).toMatchObject({
      EvaluationPeriods: 360,
      DatapointsToAlarm: 22,
    });
    // The availability ratio: threshold is burn × (1 − target), over the window as one period.
    expect(named('slo-availability-burn-page-long')).toMatchObject({
      Threshold: 0.072,
      EvaluationPeriods: 1,
    });
    // Low-traffic guard: under the minimum the share is 0.
    expect(JSON.stringify(named('slo-availability-burn-page-long')?.['Metrics'])).toContain(
      `IF(t >= ${String(SLO.availabilityMinRequests)}`,
    );
    expect(named('slo-availability-burn-ticket-short')).toMatchObject({ Threshold: 0.03 });
  });

  it('the dashboard has the six rows and an alarm widget with every alarm', () => {
    const dash = resources('AWS::CloudWatch::Dashboard')[0];
    const body = JSON.stringify(dash?.['DashboardBody']);
    for (const row of [
      'SLOs',
      'API',
      'Workers and outbox',
      'Scheduler',
      'Discovery and LLM',
      'Phone app',
      'Alarms',
    ])
      expect(body, row).toContain(`## ${row}`);
    for (const id of T718_ALARM_IDS) expect(byName(id), id).toBeDefined();
    expect(body).toContain('Security, platform and SLO alarms');
    // T-936 §5: the phone row reads the T-936 instruments.
    for (const metric of [
      'mobile.crashes',
      'mobile.sessions',
      'mobile.cold_start',
      'mobile.screen_slow',
      'mobile.call_failed',
    ])
      expect(body, metric).toContain(metric);
  });

  it('every alarm on an EMF metric reads a dimension set the instrument publishes', () => {
    const reads: { metric: string; dims: string[] }[] = [];
    const collect = (m: Props) => {
      if (m['Namespace'] === EMF_NAMESPACE && typeof m['MetricName'] === 'string')
        reads.push({
          metric: m['MetricName'],
          dims: ((m['Dimensions'] as { Name: string }[] | undefined) ?? [])
            .map((d) => d.Name)
            .sort(),
        });
    };
    for (const a of alarms) {
      collect(a);
      for (const q of (a['Metrics'] as { MetricStat?: { Metric: Props } }[] | undefined) ?? [])
        if (q.MetricStat) collect(q.MetricStat.Metric);
    }
    const emf = reads.filter((r) => r.metric.includes('.'));
    expect(emf.length).toBeGreaterThan(10);
    for (const r of emf) {
      const sets = EMF_DIMENSION_SETS[r.metric];
      expect(sets, r.metric).toBeDefined();
      expect(
        sets?.some((s) => JSON.stringify(s) === JSON.stringify(r.dims)),
        `${r.metric} [${r.dims.join(',')}]`,
      ).toBe(true);
    }
  });

  it('adds no metric filter for instrument metrics (D1)', () => {
    const filters = resources('AWS::Logs::MetricFilter');
    // Instrument names have dots; log-derived metric names never do.
    for (const f of filters)
      for (const t of f['MetricTransformations'] as { MetricName: string }[])
        expect(t.MetricName).not.toMatch(/\./);
  });

  it('docs/runbooks/slo.md has a line for every alarm', () => {
    const doc = readFileSync(
      fileURLToPath(new URL('../../docs/runbooks/slo.md', import.meta.url)),
      'utf8',
    );
    for (const id of T718_ALARM_IDS) expect(doc, id).toMatch(new RegExp(`\`${id}\``));
  });
});
