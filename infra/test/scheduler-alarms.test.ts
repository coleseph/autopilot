/**
 * T-703 AC 2: a stale scheduled job alarms, and so does a scheduler that stopped checking in. The
 * stale check runs in the scheduler against registered jobs only, so a job not yet wired in a
 * deployment never alarms (no per-job alarm breaching from the first deploy).
 */
import {
  SCHEDULER_CHECK_MISSING_MINUTES,
  SCHEDULER_ROLES,
} from '@autopilot/observability/alert-rules';
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { build } from './helpers.js';

type Props = Record<string, unknown>;

describe('scheduler alarms (T-703)', { timeout: 60_000 }, () => {
  const platform = build().stacks.dev.platform;
  const template = Template.fromStack(platform);
  const alarms = Object.values(template.findResources('AWS::CloudWatch::Alarm')).map(
    (a) => (a as { Properties: Props }).Properties,
  );
  const byMetric = (m: string) => alarms.filter((p) => p['MetricName'] === m);

  it('alarms on any stale job line, without breaching on missing data', () => {
    const found = byMetric('SchedulerStale');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      ComparisonOperator: 'GreaterThanOrEqualToThreshold',
      Threshold: 1,
      TreatMissingData: 'notBreaching',
    });
  });

  it('alarms per role when no scheduler check arrives, breaching on missing data', () => {
    const found = byMetric('SchedulerCheck');
    expect(found).toHaveLength(SCHEDULER_ROLES.length);
    for (const role of SCHEDULER_ROLES) {
      const a = found.find((p) =>
        (p['Dimensions'] as { Name: string; Value: string }[] | undefined)?.some(
          (d) => d.Name === 'Role' && d.Value === role,
        ),
      );
      expect(a, role).toMatchObject({
        ComparisonOperator: 'LessThanThreshold',
        Threshold: 1,
        TreatMissingData: 'breaching',
        Period: SCHEDULER_CHECK_MISSING_MINUTES * 60,
      });
    }
  });

  it('alarms when a deployed service turns a scheduled job off', () => {
    expect(byMetric('SchedulerDisabled')).toHaveLength(1);
    expect(byMetric('SchedulerDisabled')[0]).toMatchObject({ Threshold: 1 });
  });

  it('alarms on a run that ignored its timeout', () => {
    expect(byMetric('SchedulerAbandoned')).toHaveLength(1);
    expect(byMetric('SchedulerAbandoned')[0]).toMatchObject({ Threshold: 1 });
  });

  it('has no per-job heartbeat alarms', () => {
    expect(byMetric('SchedulerRunOk')).toHaveLength(0);
  });

  it('feeds both alarms from metric filters on the log groups', () => {
    const filters = Object.values(template.findResources('AWS::Logs::MetricFilter')).map(
      (f) => (f as { Properties: Props }).Properties,
    );
    for (const event of ['scheduler.check', 'scheduler.stale', 'scheduler.disabled']) {
      expect(
        filters.some((f) => f['FilterPattern'] === `{ $.event = "${event}" }`),
        event,
      ).toBe(true);
    }
  });

  it('puts worker-only filters on the two worker log groups alone (stack resource cap)', () => {
    const filters = Object.values(template.findResources('AWS::Logs::MetricFilter')).map(
      (f) => (f as { Properties: Props }).Properties,
    );
    const groups = (event: string) =>
      filters
        .filter((f) => String(f['FilterPattern']).includes(`"${event}"`))
        .map((f) => JSON.stringify(f['LogGroupName']));
    for (const event of ['scheduler.check', 'scheduler.stale', 'outbox.dead']) {
      const found = groups(event);
      expect(found, event).toHaveLength(2);
      expect(
        found.some((g) => g.includes('ComputeWorkers')),
        event,
      ).toBe(true);
      expect(
        found.some((g) => g.includes('ComputePrivacyWorkers')),
        event,
      ).toBe(true);
    }
  });
});
