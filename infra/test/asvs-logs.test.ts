/**
 * T-510: evidence for ASVS V16.4.3 (T-105/T-112). Every container ships its logs off the task, to a
 * CloudWatch Logs group in the platform stack (a logically separate system), encrypted and retained,
 * so a compromised task cannot rewrite what it already logged. That no task role may delete or
 * reconfigure logs is pinned in policy.test.ts ("S4: ... denied deleting or reconfiguring logs").
 */
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { build, SERVICES_CONTEXT } from './helpers.js';

type Container = {
  Name: string;
  LogConfiguration?: { LogDriver: string; Options: Record<string, unknown> };
};
type TaskDef = { Family: string; ContainerDefinitions: Container[] };

const built = build(SERVICES_CONTEXT);
const services = built.stacks.dev.services;
if (services === undefined) throw new Error('services stack not built');
const defs = Object.values(
  Template.fromStack(services).findResources('AWS::ECS::TaskDefinition'),
).map((r) => (r as { Properties: TaskDef }).Properties);
const groups = Object.values(
  Template.fromStack(built.stacks.dev.platform).findResources('AWS::Logs::LogGroup'),
).map((r) => (r as { Properties: Record<string, unknown> }).Properties);

describe('T-510 ASVS log transport', { timeout: 60_000 }, () => {
  it('T-510: test for ASVS V16.4.3 every container ships its logs to CloudWatch Logs off the task', () => {
    expect(defs.length).toBeGreaterThanOrEqual(6);
    for (const d of defs)
      for (const c of d.ContainerDefinitions) {
        expect(c.LogConfiguration?.LogDriver, `${d.Family}/${c.Name}`).toBe('awslogs');
        expect(c.LogConfiguration?.Options['awslogs-group'], `${d.Family}/${c.Name}`).toBeDefined();
      }
    // The log groups live in the platform stack, each encrypted with a KMS key and retained.
    expect(groups.length).toBeGreaterThan(0);
    for (const g of groups) {
      expect(g['KmsKeyId'], JSON.stringify(g['LogGroupName'])).toBeDefined();
      expect(g['RetentionInDays'], JSON.stringify(g['LogGroupName'])).toBeDefined();
    }
  });
});
