/** T-703 AC 2: one missed-heartbeat alarm per scheduled job, breaching on missing data. */
import { SCHEDULED_JOBS } from '@autopilot/contracts';
import { schedulerHeartbeat } from '@autopilot/observability/alert-rules';
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { build } from './helpers.js';

describe('scheduled job heartbeat alarms (T-703)', { timeout: 60_000 }, () => {
  const platform = build().stacks.dev.platform;
  const template = Template.fromStack(platform);
  const alarms = template.findResources('AWS::CloudWatch::Alarm');

  it('every job in SCHEDULED_JOBS has a heartbeat alarm over two of its periods', () => {
    for (const [job, spec] of Object.entries(SCHEDULED_JOBS)) {
      const hb = schedulerHeartbeat(spec.everyMs);
      const found = Object.values(alarms).filter((a) => {
        const p = (a as { Properties: Record<string, unknown> }).Properties;
        const dims = p['Dimensions'] as { Name: string; Value: string }[] | undefined;
        return p['MetricName'] === 'SchedulerRunOk' && dims?.some((d) => d.Value === job);
      });
      expect(found, job).toHaveLength(1);
      const p = (found[0] as { Properties: Record<string, unknown> }).Properties;
      expect(p).toMatchObject({
        ComparisonOperator: 'LessThanThreshold',
        Threshold: 1,
        TreatMissingData: 'breaching',
        Period: hb.periodMinutes * 60,
        EvaluationPeriods: hb.periods,
      });
      expect(hb.periodMinutes * 60_000 * hb.periods).toBeGreaterThanOrEqual(2 * spec.everyMs);
    }
  });

  it('counts long cadences in day-long periods', () => {
    expect(schedulerHeartbeat(15 * 60_000)).toEqual({ periodMinutes: 15, periods: 2 });
    expect(schedulerHeartbeat(24 * 3_600_000)).toEqual({ periodMinutes: 1440, periods: 2 });
    expect(schedulerHeartbeat(7 * 24 * 3_600_000)).toEqual({ periodMinutes: 1440, periods: 14 });
  });
});
