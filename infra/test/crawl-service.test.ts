/**
 * T-950 part 4: the crawl service, its task role, its autoscaling and its alarms.
 */
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { CRAWL_SHAPE_VENDORS } from '@autopilot/observability/alert-rules';
import { SCHEDULED_JOBS } from '@autopilot/contracts';
import { CRAWL_ALARMS, CRAWL_SCALING } from '../src/constructs/crawl-metrics.js';
import { CRAWL_WORKERS_MAX_TASKS } from '../src/constructs/service-env.js';
import { build, nestedStacks, SERVICES_CONTEXT } from './helpers.js';

type Props = Record<string, unknown>;
type Statement = { Action?: string | string[]; Resource?: unknown; Effect?: string };

const dev = build(SERVICES_CONTEXT).stacks.dev;
const prodBuilt = build({
  ...SERVICES_CONTEXT,
  prodDomain: 'example.test',
  prodAdminCertificateArn:
    'arn:aws:acm:us-east-1:222222222222:certificate/44444444-4444-4444-4444-444444444444',
  prodCertificateArn:
    'arn:aws:acm:us-east-1:222222222222:certificate/55555555-5555-5555-5555-555555555555',
  prodWorkosClientId: 'client_prod',
  prodWorkosStaffOrgId: 'org_prod',
  prodStaffEmailDomain: 'example.test',
});

const asArray = <T>(v: T | T[] | undefined): T[] =>
  v === undefined ? [] : Array.isArray(v) ? v : [v];
const policyStatements = (props: Props): Statement[] =>
  asArray((props['PolicyDocument'] as { Statement: Statement | Statement[] }).Statement);

describe('T-950: the crawl service', { timeout: 120_000 }, () => {
  it('T-950 AC 2: a crawl service exists in every built environment, because discovery.crawl is gone', () => {
    // The general workers no longer schedule the crawl (part 3). Without this service no board is
    // ever refreshed, so the assertion is tied to the catalogue: while the job is absent, the
    // service must be there; if the job returns, this test is the place to revisit.
    expect(Object.keys(SCHEDULED_JOBS)).not.toContain('discovery.crawl');
    for (const env of [dev, prodBuilt.stacks.prod]) {
      const services = env.services;
      if (services === undefined) throw new Error('services stack not built');
      const t = Template.fromStack(services);
      const families = Object.values(t.findResources('AWS::ECS::TaskDefinition')).map(
        (r) => (r as { Properties: { Family: string } }).Properties.Family,
      );
      expect(families.some((f) => f.endsWith('-crawl-workers'))).toBe(true);
      const defs = Object.values(t.findResources('AWS::ECS::TaskDefinition')).map(
        (r) =>
          (
            r as {
              Properties: {
                Family: string;
                ContainerDefinitions: { Environment: { Name: string; Value: unknown }[] }[];
              };
            }
          ).Properties,
      );
      const crawl = defs.find((d) => d.Family.endsWith('-crawl-workers'));
      const role = crawl?.ContainerDefinitions[0]?.Environment.find(
        (e) => e.Name === 'WORKER_ROLE',
      );
      expect(role?.Value).toBe('crawl');
    }
  });

  it('T-950 AC 2: its task role holds the database login and the crawl cache, and no key or bucket', () => {
    const t = Template.fromStack(dev.platform);
    const roles = Object.entries(t.findResources('AWS::IAM::Role')).filter(([id]) =>
      /ComputeCrawlWorkersTaskRole/u.test(id),
    );
    expect(roles).toHaveLength(1);
    const policies = Object.entries(t.findResources('AWS::IAM::Policy')).filter(([id]) =>
      /ComputeCrawlWorkersTaskRole/u.test(id),
    );
    const statements = policies.flatMap(([, r]) =>
      policyStatements((r as { Properties: Props }).Properties),
    );
    const allowed = statements.filter((s) => s.Effect !== 'Deny');
    const actions = allowed.flatMap((s) => asArray(s.Action));
    expect(actions.sort()).toEqual(['elasticache:Connect', 'rds-db:connect']);
    // No kms, s3, lambda, secretsmanager or sts action at all: neither the data key nor the credentials key.
    for (const a of actions) expect(a).not.toMatch(/^(kms|s3|lambda|secretsmanager|sts):/u);
    expect(JSON.stringify(statements)).not.toMatch(
      /dbuser:[^"]*(autopilot_worker_login|autopilot_app_login)/u,
    );
    expect(JSON.stringify(statements)).toContain('autopilot_crawl_login');
  });

  it('T-950 AC 2: prod crawl workers step between one and ten tasks on the oldest due board', () => {
    const services = prodBuilt.stacks.prod.services;
    if (services === undefined) throw new Error('prod services stack not built');
    const t = Template.fromStack(services);
    const targets = Object.values(
      t.findResources('AWS::ApplicationAutoScaling::ScalableTarget'),
    ).map((r) => (r as { Properties: { MinCapacity: number; MaxCapacity: number } }).Properties);
    expect(
      targets.filter(
        (x) =>
          x.MinCapacity === CRAWL_SCALING.minTasks && x.MaxCapacity === CRAWL_WORKERS_MAX_TASKS,
      ),
    ).toHaveLength(1);
    const alarms = Object.values(t.findResources('AWS::CloudWatch::Alarm')).map(
      (r) => (r as { Properties: Props }).Properties,
    );
    const out = alarms.find(
      (a) =>
        a['MetricName'] === 'CrawlLaneOldestDueAge' &&
        a['Threshold'] === CRAWL_SCALING.outAboveSeconds,
    );
    const inn = alarms.find(
      (a) =>
        a['MetricName'] === 'CrawlLaneOldestDueAge' &&
        a['Threshold'] === CRAWL_SCALING.inBelowSeconds,
    );
    // Twice the one-hour minimum interval for ten one-minute datapoints.
    expect(CRAWL_SCALING.outAboveSeconds).toBe(7_200);
    expect(out).toMatchObject({
      EvaluationPeriods: 10,
      ComparisonOperator: 'GreaterThanThreshold',
      TreatMissingData: 'notBreaching',
    });
    // No report must never step the fleet down.
    expect(inn).toMatchObject({
      EvaluationPeriods: 30,
      ComparisonOperator: 'LessThanThreshold',
      TreatMissingData: 'notBreaching',
    });
    const steps = Object.values(t.findResources('AWS::ApplicationAutoScaling::ScalingPolicy'))
      .map((r) => (r as { Properties: Props }).Properties)
      .filter((p) => p['PolicyName'] !== undefined && JSON.stringify(p).includes('Crawl'))
      .map(
        (p) =>
          (
            p['StepScalingPolicyConfiguration'] as {
              StepAdjustments: { ScalingAdjustment: number }[];
            }
          ).StepAdjustments[0]?.ScalingAdjustment,
      )
      .sort();
    expect(steps).toEqual([-1, 2]);
    // dev keeps one task and scales nothing.
    const devServices = dev.services;
    if (devServices === undefined) throw new Error('dev services stack not built');
    expect(
      Object.keys(
        Template.fromStack(devServices).findResources(
          'AWS::ApplicationAutoScaling::ScalableTarget',
        ),
      ),
    ).toHaveLength(0);
  });

  it('T-950 AC 2: a down service pages, and the backlog, lease and host alarms exist with their numbers', () => {
    const services = prodBuilt.stacks.prod.services;
    if (services === undefined) throw new Error('prod services stack not built');
    const down = Object.values(
      Template.fromStack(services).findResources('AWS::CloudWatch::Alarm'),
    ).map((a) => (a as { Properties: Props }).Properties);
    const gone = down.find(
      (a) => a['MetricName'] === 'RunningTaskCount' && /crawl/iu.test(JSON.stringify(a)),
    );
    expect(gone).toMatchObject({
      ComparisonOperator: 'LessThanThreshold',
      Threshold: 1,
      EvaluationPeriods: 5,
      TreatMissingData: 'breaching',
    });
    const platform = prodBuilt.stacks.prod.platform;
    const stacks = [platform, ...nestedStacks(platform)].map((s) => Template.fromStack(s));
    const named = (alarm: string): Props | undefined =>
      stacks
        .flatMap((t) => Object.values(t.findResources('AWS::CloudWatch::Alarm')))
        .map((a) => (a as { Properties: Props }).Properties)
        .find((p) => p['AlarmName'] === `autopilot-prod-${alarm}`);
    expect(named('crawl-backlog-old')).toMatchObject({
      Threshold: CRAWL_ALARMS.backlogAgeSeconds,
      EvaluationPeriods: CRAWL_ALARMS.backlogMinutes / 5,
      ComparisonOperator: 'GreaterThanThreshold',
    });
    expect(named('crawl-lease-lost-high')).toMatchObject({
      Threshold: CRAWL_ALARMS.leaseLostRatio * 100,
      EvaluationPeriods: CRAWL_ALARMS.leaseLostMinutes / 5,
    });
    expect(named('crawl-host-paused')).toMatchObject({
      Threshold: CRAWL_ALARMS.pausedPerHost,
      EvaluationPeriods: CRAWL_ALARMS.pausedMinutes / 5,
    });
  });

  it('T-821: the detail queue raises a ticket for a wanted, a new and a sweep detail that waits too long', () => {
    const platform = prodBuilt.stacks.prod.platform;
    const stacks = [platform, ...nestedStacks(platform)].map((s) => Template.fromStack(s));
    const named = (alarm: string): Props | undefined =>
      stacks
        .flatMap((t) => Object.values(t.findResources('AWS::CloudWatch::Alarm')))
        .map((a) => (a as { Properties: Props }).Properties)
        .find((p) => p['AlarmName'] === `autopilot-prod-${alarm}`);
    expect(named('crawl-detail-wanted-old')).toMatchObject({
      MetricName: 'CrawlDetailOldestWantedAge',
      Statistic: 'Maximum',
      Threshold: 3_600,
      EvaluationPeriods: 6,
      ComparisonOperator: 'GreaterThanThreshold',
    });
    expect(named('crawl-detail-new-old')).toMatchObject({
      MetricName: 'CrawlDetailOldestNewAge',
      Threshold: 7 * 86_400,
      ComparisonOperator: 'GreaterThanThreshold',
    });
    expect(named('crawl-detail-sweep-old')).toMatchObject({
      MetricName: 'CrawlDetailOldestSweepAge',
      Threshold: 14 * 86_400,
      ComparisonOperator: 'GreaterThanThreshold',
    });
  });

  it('T-822 AC 4: a shape change raises one alarm per hiring system, never one per board', () => {
    const platform = prodBuilt.stacks.prod.platform;
    const stacks = [platform, ...nestedStacks(platform)].map((s) => Template.fromStack(s));
    const alarms = stacks
      .flatMap((t) => Object.values(t.findResources('AWS::CloudWatch::Alarm')))
      .map((a) => (a as { Properties: Props }).Properties)
      .filter((p) => p['MetricName'] === 'CrawlBoardShapeFailed');
    expect(alarms.map((a) => a['AlarmName']).sort()).toEqual(
      [...CRAWL_SHAPE_VENDORS].map((v) => `autopilot-prod-crawl-shape-changed-${v}`).sort(),
    );
    for (const a of alarms) {
      expect(a).toMatchObject({
        Namespace: 'Autopilot/Workers',
        Statistic: 'Sum',
        Period: CRAWL_ALARMS.shapeFailedMinutes * 60,
        Threshold: CRAWL_ALARMS.shapeFailedBoards,
        EvaluationPeriods: 1,
      });
      // The hiring system is the metric's only dimension: nothing can tell two boards apart.
      expect(a['Dimensions']).toEqual([
        { Name: 'Vendor', Value: String(a['AlarmName']).replace(/^.*crawl-shape-changed-/u, '') },
      ]);
    }
    // The metric is counted from the crawl fleet's log group, by the same dimension.
    const filters = stacks
      .flatMap((t) => Object.values(t.findResources('AWS::Logs::MetricFilter')))
      .map((f) => (f as { Properties: Props }).Properties)
      .filter((p) => JSON.stringify(p).includes('CrawlBoardShapeFailed'));
    expect(filters.length).toBeGreaterThan(0);
    for (const f of filters) {
      expect(JSON.stringify(f['MetricTransformations'])).toContain(
        '"Key":"Vendor","Value":"$.vendor"',
      );
      expect(f['FilterPattern']).toContain('crawl.board.shape_failed');
    }
  });
});
