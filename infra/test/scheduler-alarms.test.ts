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
import { build, nestedStacks, TEST_CONTEXT } from './helpers.js';

type Props = Record<string, unknown>;

describe('scheduler alarms (T-703)', { timeout: 60_000 }, () => {
  const platform = build().stacks.dev.platform;
  const template = Template.fromStack(platform);
  // The metric filters live in a nested stack under Observability (500-resource cap).
  const filterTemplates = [template, ...nestedStacks(platform).map((n) => Template.fromStack(n))];
  const allFilters = () =>
    filterTemplates.flatMap((t) =>
      Object.values(t.findResources('AWS::Logs::MetricFilter')).map(
        (f) => (f as { Properties: Props }).Properties,
      ),
    );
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
    // This dev build has no Gmail settings, so it runs no gmail service and expects no gmail check.
    const roles = SCHEDULER_ROLES.filter((r) => r !== 'gmail');
    expect(found).toHaveLength(roles.length);
    for (const role of roles) {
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
    const filters = allFilters();
    for (const event of ['scheduler.check', 'scheduler.stale', 'scheduler.disabled']) {
      expect(
        filters.some((f) => f['FilterPattern'] === `{ $.event = "${event}" }`),
        event,
      ).toBe(true);
    }
  });

  it('CO-18: with Gmail configured, the gmail role gets its check alarm and the worker filters', () => {
    const withGmail = build({
      ...TEST_CONTEXT,
      devGmailClientId: 'client-123456.apps.googleusercontent.com',
      devGmailPushServiceAccount: 'push@autopilot-gmail.iam.gserviceaccount.com',
      devGmailPushTopic: 'projects/autopilot-gmail/topics/gmail-changes',
      devGmailPushSubscription: 'projects/autopilot-gmail/subscriptions/gmail-push',
    }).stacks.dev.platform;
    const tpl = Template.fromStack(withGmail);
    const checks = Object.values(tpl.findResources('AWS::CloudWatch::Alarm'))
      .map((a) => (a as { Properties: Props }).Properties)
      .filter((p) => p['MetricName'] === 'SchedulerCheck');
    expect(checks).toHaveLength(SCHEDULER_ROLES.length);
    const filters = [tpl, ...nestedStacks(withGmail).map((n) => Template.fromStack(n))].flatMap(
      (t) =>
        Object.values(t.findResources('AWS::Logs::MetricFilter')).map(
          (f) => (f as { Properties: Props }).Properties,
        ),
    );
    const groups = filters
      .filter((f) => String(f['FilterPattern']).includes('"scheduler.check"'))
      .map((f) => JSON.stringify(f['LogGroupName']));
    expect(groups).toHaveLength(3);
    expect(groups.some((g) => g.includes('ComputeGmailWorkers'))).toBe(true);
  });

  it('puts worker-only filters on the two worker log groups alone (stack resource cap)', () => {
    const filters = allFilters();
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
