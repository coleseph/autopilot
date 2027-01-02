/**
 * T-981: what an empty environment costs per month, priced from the synthesized templates at
 * AWS's public us-east-1 list prices (an estimate: it leaves out logs, traffic, custom metrics and
 * everything priced by use). One place for the price table, so a change in the stacks moves the
 * floor and the test in cost-floor.test.ts compares it with the budget.
 */
import type { Stack } from 'aws-cdk-lib';
import { allResources, type CfnResource } from './helpers.js';

const H = 730; // hours in a month, as AWS prices it
const PRICE = {
  natGatewayHour: 0.045,
  interfaceEndpointHourPerZone: 0.01,
  loadBalancerHour: 0.0225,
  fargateVcpuHour: 0.03238, // arm64
  fargateGbHour: 0.00356, // arm64
  fargateVcpuHourX86: 0.04048,
  fargateGbHourX86: 0.004445,
  kmsKeyMonth: 1,
  secretMonth: 0.4,
  wafWebAclMonth: 5,
  serverlessCacheMonth: 6, // 100 MB minimum of Valkey serverless
  networkFirewallEndpointHour: 0.395, // one endpoint in one zone
} as const;
/** On-demand hour, single zone, PostgreSQL, us-east-1. */
const RDS_HOUR: Record<string, number> = {
  'db.t4g.medium': 0.065,
  'db.t4g.large': 0.129,
  'db.m7g.large': 0.168,
};
const EC2_HOUR: Record<string, number> = {
  't4g.nano': 0.0042,
  't4g.micro': 0.0084,
  't4g.small': 0.0168,
};
const RDS_GP3_GIB_MONTH = 0.115;

interface Line {
  readonly what: string;
  readonly usd: number;
}

const FARGATE_CPU: Record<string, number> = {
  '256': 0.25,
  '512': 0.5,
  '1024': 1,
  '2048': 2,
  '4096': 4,
};

/** Fargate at the services' minimum task counts. */
function fargateMonth(byType: (t: string) => [string, CfnResource][]): number {
  const p = (r: CfnResource) => r.Properties ?? {};
  const tasks = new Map<string, { cpu: number; gb: number; arm: boolean }>();
  for (const [id, r] of byType('AWS::ECS::TaskDefinition')) {
    const cpu = FARGATE_CPU[String(p(r)['Cpu'])];
    const mem = Number(p(r)['Memory']) / 1024;
    const arch = (p(r)['RuntimePlatform'] as { CpuArchitecture?: string } | undefined)
      ?.CpuArchitecture;
    if (cpu === undefined || Number.isNaN(mem)) continue;
    tasks.set(id, { cpu, gb: mem, arm: arch === 'ARM64' });
  }
  let fargate = 0;
  for (const [, r] of byType('AWS::ECS::Service')) {
    const ref = (p(r)['TaskDefinition'] as { Ref?: string } | undefined)?.Ref;
    const def = ref === undefined ? undefined : tasks.get(ref);
    const count = Number(p(r)['DesiredCount'] ?? 1);
    if (def === undefined) continue;
    const vcpu = def.arm ? PRICE.fargateVcpuHour : PRICE.fargateVcpuHourX86;
    const gb = def.arm ? PRICE.fargateGbHour : PRICE.fargateGbHourX86;
    fargate += count * (def.cpu * vcpu + def.gb * gb) * H;
  }
  return fargate;
}

export function costFloor(stacks: readonly Stack[]): { total: number; lines: Line[] } {
  const all: [string, CfnResource][] = stacks.flatMap((s) => allResources(s));
  const byType = (t: string) => all.filter(([, r]) => r.Type === t);
  const lines: Line[] = [];
  const add = (what: string, usd: number) => lines.push({ what, usd });
  const p = (r: CfnResource) => r.Properties ?? {};

  add('NAT gateways', byType('AWS::EC2::NatGateway').length * PRICE.natGatewayHour * H);
  let zones = 0;
  for (const [, r] of byType('AWS::EC2::VPCEndpoint')) {
    if (p(r)['VpcEndpointType'] === 'Interface')
      zones += ((p(r)['SubnetIds'] as unknown[] | undefined) ?? []).length;
  }
  add('interface endpoints (per zone)', zones * PRICE.interfaceEndpointHourPerZone * H);
  add(
    'load balancers',
    byType('AWS::ElasticLoadBalancingV2::LoadBalancer').length * PRICE.loadBalancerHour * H,
  );
  for (const [, r] of byType('AWS::RDS::DBInstance')) {
    const cls = String(p(r)['DBInstanceClass']);
    const hour = RDS_HOUR[cls];
    if (hour === undefined) throw new Error(`no price for ${cls}: add it to cost-floor.ts`);
    const multi = p(r)['MultiAZ'] === true ? 2 : 1;
    add(
      `database ${cls}`,
      (hour * H + Number(p(r)['AllocatedStorage'] ?? 0) * RDS_GP3_GIB_MONTH) * multi,
    );
  }
  for (const [, r] of byType('AWS::EC2::Instance')) {
    const hour = EC2_HOUR[String(p(r)['InstanceType'])];
    if (hour === undefined) throw new Error(`no price for ${String(p(r)['InstanceType'])}`);
    add('bastion', hour * H);
  }
  let firewallZones = 0;
  for (const [, r] of byType('AWS::NetworkFirewall::Firewall'))
    firewallZones += ((p(r)['SubnetMappings'] as unknown[] | undefined) ?? []).length;
  add('runner network firewall (per zone)', firewallZones * PRICE.networkFirewallEndpointHour * H);
  add('KMS keys', byType('AWS::KMS::Key').length * PRICE.kmsKeyMonth);
  add('secrets', byType('AWS::SecretsManager::Secret').length * PRICE.secretMonth);
  add('WAF web ACLs', byType('AWS::WAFv2::WebACL').length * PRICE.wafWebAclMonth);
  add(
    'serverless cache',
    byType('AWS::ElastiCache::ServerlessCache').length * PRICE.serverlessCacheMonth,
  );

  add('Fargate tasks at minimum counts', fargateMonth(byType));
  return { total: lines.reduce((a, l) => a + l.usd, 0), lines };
}
