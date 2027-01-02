/**
 * T-981 (F-143): each environment's monthly budget is above what the empty environment costs, and
 * the endpoints sit where the item says. The floor is priced from the synthesized stacks (cost-floor.ts).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { loadConfig, RUNNER_ZONE_BUDGET_USD } from '../src/config.js';
import { LLM_BUDGET_SHARE } from '@autopilot/observability/alert-rules';
import { costFloor } from './cost-floor.js';
import { build, RUNNER_CONTEXT, SERVICES_CONTEXT } from './helpers.js';

const ctx: Record<string, string> = { ...SERVICES_CONTEXT, stagingAccount: '333333333333' };
for (const env of ['staging', 'prod']) {
  ctx[`${env}Domain`] = `${env}.example.test`;
  ctx[`${env}AdminCertificateArn`] = ctx['devAdminCertificateArn'] as string;
  ctx[`${env}WorkosClientId`] = 'client_test';
  ctx[`${env}WorkosStaffOrgId`] = 'org_test';
  ctx[`${env}StaffEmailDomain`] = 'example.test';
  ctx[`${env}CertificateArn`] = ctx['devCertificateArn'] as string;
}
const built = build(ctx);
const envs = {
  dev: built.stacks.dev,
  staging: built.staging,
  prod: built.stacks.prod,
} as const;

/** The priced part is only part of the bill (logs, traffic, metrics): keep a fifth for the rest. */
const UNPRICED_SHARE = 0.25;

describe('T-981 budgets against the floor of each environment', { timeout: 120_000 }, () => {
  for (const name of ['dev', 'staging', 'prod'] as const) {
    it(`T-981 AC 1: ${name}: the warning at 80% of the budget is above the priced floor with room for the unpriced rest`, () => {
      const stacks = envs[name];
      if (stacks === undefined) throw new Error(`${name} not built`);
      const floor = costFloor([stacks.platform, ...(stacks.services ? [stacks.services] : [])]);
      const config = loadConfig(name, (k) => ctx[k]);
      const lines = floor.lines.map((l) => `${l.what}: ${Math.round(l.usd)}`).join(', ');
      expect(
        config.monthlyBudgetUsd * 0.8,
        `${name} floor ${Math.round(floor.total)} (${lines})`,
      ).toBeGreaterThan(floor.total * (1 + UNPRICED_SHARE));
    });
  }
});

describe('T-759 the budget counts the cloud runner', { timeout: 240_000 }, () => {
  // The same three environments with the runner lane deployed in each.
  const on: Record<string, string> = { ...ctx, ...RUNNER_CONTEXT };
  for (const env of ['dev', 'staging', 'prod']) {
    on[`${env}AutoRunnerApiUrl`] = 'https://api.internal.example';
    on[`${env}AutoRunnerApiCertificateArn`] =
      RUNNER_CONTEXT['devAutoRunnerApiCertificateArn'] ?? '';
  }
  const withRunner = build(on);
  const lane = {
    dev: withRunner.stacks.dev,
    staging: withRunner.staging,
    prod: withRunner.stacks.prod,
  } as const;
  const FIREWALL = 'runner network firewall (per zone)';
  const floorOf = (stacks: (typeof lane)[keyof typeof lane]) => {
    if (stacks === undefined) throw new Error('not built');
    return costFloor([stacks.platform, ...(stacks.services ? [stacks.services] : [])]);
  };

  for (const name of ['dev', 'staging', 'prod'] as const) {
    it(`T-759 AC 7: ${name}: with the runner on, its one zone is priced and the budget is raised by it`, () => {
      const off = floorOf(envs[name]);
      const floor = floorOf(lane[name]);
      // One firewall endpoint in one zone, all month: the largest fixed cost of the runner.
      expect(off.lines.find((l) => l.what === FIREWALL)?.usd).toBe(0);
      expect(Math.round(floor.lines.find((l) => l.what === FIREWALL)?.usd ?? 0)).toBe(288);
      const config = loadConfig(name, (k) => on[k]);
      const without = loadConfig(name, (k) => ctx[k]);
      expect(config.monthlyBudgetUsd).toBe(without.monthlyBudgetUsd + RUNNER_ZONE_BUDGET_USD);
      // The whole priced runner in one zone: firewall, NAT gateway, endpoints, load balancers.
      expect(Math.round(floor.total - off.total)).toBe(391);
      const lines = floor.lines.map((l) => `${l.what}: ${Math.round(l.usd)}`).join(', ');
      expect(
        config.monthlyBudgetUsd * 0.8,
        `${name} floor ${Math.round(floor.total)} (${lines})`,
      ).toBeGreaterThan(floor.total * (1 + UNPRICED_SHARE));
    });
  }

  it('T-759 AC 7: three zones in production raise the budget three times', () => {
    const three = loadConfig('prod', (k) => ({ ...on, prodAutoRunnerZones: '3' })[k]);
    const none = loadConfig('prod', (k) => ctx[k]);
    expect(three.monthlyBudgetUsd).toBe(none.monthlyBudgetUsd + 3 * RUNNER_ZONE_BUDGET_USD);
  });
});

describe('T-981 where the private endpoints are', { timeout: 120_000 }, () => {
  const SERVICE = ['secretsmanager', 'kms', 'logs', 'ecr.api', 'ecr.dkr', 'sts'];
  const BREAK_GLASS = ['ssm', 'ssmmessages', 'ec2messages'];
  const zonesOf = (stacks: (typeof envs)[keyof typeof envs]) => {
    if (stacks === undefined) throw new Error('not built');
    const t = Template.fromStack(stacks.platform).toJSON() as {
      Resources: Record<string, { Type: string; Properties: Record<string, unknown> }>;
    };
    const out: Record<string, number> = {};
    for (const r of Object.values(t.Resources)) {
      if (r.Type !== 'AWS::EC2::VPCEndpoint' || r.Properties['VpcEndpointType'] !== 'Interface')
        continue;
      const service = JSON.stringify(r.Properties['ServiceName']).match(
        /(secretsmanager|kms|logs|ecr\.api|ecr\.dkr|sts|ssmmessages|ec2messages|ssm)/u,
      )?.[1];
      if (service !== undefined) out[service] = (r.Properties['SubnetIds'] as unknown[]).length;
    }
    return out;
  };
  it('T-981 AC 2: dev and staging place every interface endpoint in one zone', () => {
    for (const name of ['dev', 'staging'] as const)
      for (const s of [...SERVICE, ...BREAK_GLASS])
        expect(zonesOf(envs[name])[s], `${name} ${s}`).toBe(1);
  });
  it('T-981 AC 2: production keeps the services in all three zones and the three break-glass ones in one', () => {
    const z = zonesOf(envs.prod);
    for (const s of SERVICE) expect(z[s], s).toBe(3);
    for (const s of BREAK_GLASS) expect(z[s], s).toBe(1);
  });
  it('T-981 AC 3: every service endpoint of the first release is still there, private DNS on', () => {
    const t = Template.fromStack(envs.prod.platform).toJSON() as {
      Resources: Record<string, { Type: string; Properties: Record<string, unknown> }>;
    };
    const interfaces = Object.values(t.Resources).filter(
      (r) => r.Type === 'AWS::EC2::VPCEndpoint' && r.Properties['VpcEndpointType'] === 'Interface',
    );
    expect(interfaces).toHaveLength(9);
    for (const r of interfaces) expect(r.Properties['PrivateDnsEnabled']).toBe(true);
  });
});

describe('T-981 what the budget change must not loosen (Security)', { timeout: 120_000 }, () => {
  type Res = { Type: string; Properties: Record<string, unknown> };
  const template = (name: 'dev' | 'staging' | 'prod') => {
    const stacks = envs[name];
    if (stacks === undefined) throw new Error(`${name} not built`);
    return (Template.fromStack(stacks.platform).toJSON() as { Resources: Record<string, Res> })
      .Resources;
  };
  // The daily limit before T-981, from the budgets of that time (dev 150, staging 300, prod 1000).
  const BEFORE = { dev: 150, staging: 300, prod: 1000 } as const;
  for (const name of ['dev', 'staging', 'prod'] as const) {
    it(`${name}: the model spend alarm keeps its limit`, () => {
      const alarm = Object.values(template(name)).find(
        (r) =>
          r.Type === 'AWS::CloudWatch::Alarm' &&
          JSON.stringify(r.Properties).includes('llm-budget-burn'),
      );
      const share = loadConfig(name, (k) => ctx[k]).llmMonthlyBudgetUsd;
      expect(share).toBe(BEFORE[name]);
      expect(alarm?.Properties['Threshold']).toBeCloseTo(
        ((BEFORE[name] * LLM_BUDGET_SHARE) / 30) * 2,
        6,
      );
    });
    it(`${name}: the bastion sits in the zone of its three Session Manager endpoints`, () => {
      const res = template(name);
      const bastion = Object.values(res).find((r) => r.Type === 'AWS::EC2::Instance');
      const zone = bastion?.Properties['AvailabilityZone'];
      expect(typeof zone).toBe('string');
      const ssm = Object.values(res).filter(
        (r) =>
          r.Type === 'AWS::EC2::VPCEndpoint' &&
          /ssm|ec2messages/u.test(JSON.stringify(r.Properties['ServiceName'])),
      );
      expect(ssm).toHaveLength(3);
      for (const e of ssm) {
        const ids = (e.Properties['SubnetIds'] as { Ref: string }[]).map((x) => x.Ref);
        expect(ids).toHaveLength(1);
        expect(res[ids[0] as string]?.Properties['AvailabilityZone']).toBe(zone);
      }
    });
  }

  it('the model spend alarm reads llmMonthlyBudgetUsd and never monthlyBudgetUsd', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../src/constructs/observability.ts', import.meta.url)),
      'utf8',
    );
    const line = source.split('\n').find((l) => l.includes('dailyLlmBudget ='));
    expect(line).toContain('llmMonthlyBudgetUsd');
    expect(line).not.toContain('monthlyBudgetUsd *');
    expect(source).not.toMatch(/config\.monthlyBudgetUsd/u);
  });
});
