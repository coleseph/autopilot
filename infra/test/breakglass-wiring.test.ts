/**
 * T-510 CO-15: the break-glass wiring each service gets. Prod break-glass stays off until the review
 * job has run green: only the privacy workers are told about the review function and the RDS audit
 * log group, and no service task may invoke the broker until `<env>BreakglassReview` is `live`.
 */
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { asArray, build, resources, SERVICES_CONTEXT } from './helpers.js';

type Env = { Name: string }[];
type TaskDef = { Family: string; ContainerDefinitions: { Environment?: Env }[] };
type Statement = { Action: string | string[]; Resource?: unknown };

const SERVICES = ['api', 'web', 'workers', 'privacy-workers', 'admin', 'scanner'] as const;

function envNames(context: Record<string, string>): Record<string, string[]> {
  const services = build(context).stacks.dev.services;
  if (services === undefined) throw new Error('services stack not built');
  const defs = Object.values(
    Template.fromStack(services).findResources('AWS::ECS::TaskDefinition'),
  ).map((r) => (r as { Properties: TaskDef }).Properties);
  return Object.fromEntries(
    SERVICES.map((s) => {
      const d = defs.find((x) => x.Family === `autopilot-dev-${s}`);
      if (d === undefined) throw new Error(`no task definition for ${s}`);
      return [s, (d.ContainerDefinitions[0]?.Environment ?? []).map((e) => e.Name)];
    }),
  );
}

/** Logical ids of the roles whose policies may invoke the function whose id starts with `fnPrefix`. */
function invokers(context: Record<string, string>, fnPrefix: string): string[] {
  const all = resources(build(context).stacks.dev.platform);
  const ids = new Set<string>();
  for (const [, r] of all) {
    if (r.Type !== 'AWS::IAM::Policy') continue;
    const doc = r.Properties?.['PolicyDocument'] as { Statement: Statement | Statement[] };
    const hit = asArray(doc.Statement).some(
      (s) =>
        asArray(s.Action).includes('lambda:InvokeFunction') &&
        JSON.stringify(s.Resource).includes(fnPrefix),
    );
    if (!hit) continue;
    for (const role of asArray(r.Properties?.['Roles'] as { Ref: string }[])) ids.add(role.Ref);
  }
  return [...ids].sort();
}

const LIVE = { ...SERVICES_CONTEXT, devBreakglassReview: 'live' };

describe('T-510 CO-15 break-glass wiring', { timeout: 120_000 }, () => {
  const env = envNames(SERVICES_CONTEXT);

  it('tells only the privacy workers where the review function and the RDS audit log are', () => {
    for (const s of SERVICES) {
      const has = (k: string) => env[s]?.includes(k) ?? false;
      const expected = s === 'privacy-workers';
      expect(has('BREAKGLASS_REVIEW_FUNCTION'), s).toBe(expected);
      expect(has('BREAKGLASS_DB_LOG_GROUP'), s).toBe(expected);
    }
  });

  it('tells only the admin console where the broker is', () => {
    for (const s of SERVICES)
      expect(env[s]?.includes('BREAKGLASS_BROKER_FUNCTION') ?? false, s).toBe(s === 'admin');
  });

  it('lets only the privacy workers invoke the review function', () => {
    const roles = invokers(SERVICES_CONTEXT, 'BreakglassReviewer');
    expect(roles).toHaveLength(1);
    expect(roles[0]).toMatch(/^ComputePrivacyWorkersTaskRole/u);
  });

  it('gives no service task the broker until the review is live, then only the admin task', () => {
    const off = invokers(SERVICES_CONTEXT, 'BreakglassBroker');
    expect(off.filter((r) => r.startsWith('Compute'))).toEqual([]);
    const live = invokers(LIVE, 'BreakglassBroker').filter((r) => r.startsWith('Compute'));
    expect(live).toHaveLength(1);
    expect(live[0]).toMatch(/^ComputeAdminTaskRole/u);
  });
});
