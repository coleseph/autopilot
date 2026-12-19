/**
 * T-409 part 3b-2a (docs/design/T-409-3b.md): the runner-only VPC has no route to the main VPC and
 * no internet gateway route from its runner subnets; its only default route is the Network
 * Firewall endpoint; the firewall allows exactly the shared domain list (default drop and alert,
 * logged); DNS Firewall allows the same names, blocks everything else and fails closed.
 */
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- CloudFormation JSON is untyped */
import { AUTO_EGRESS_DOMAINS, AUTO_VENDOR_DOMAINS } from '@autopilot/contracts/auto-egress';
import { describe, expect, it } from 'vitest';
import { dnsAllowList, firewallTargets } from '../src/constructs/runner-network.js';
import { build, resources, RUNNER_CONTEXT, type CfnResource } from './helpers.js';

const built = build(RUNNER_CONTEXT);
const all = resources(built.stacks.dev.platform);
const byType = (t: string, idPrefix = 'RunnerNetwork'): CfnResource[] =>
  all.filter(([id, r]) => r.Type === t && id.startsWith(idPrefix)).map(([, r]) => r);
const props = (r: CfnResource | undefined): Record<string, any> => (r?.Properties ?? {}) as never;

describe('runner network', () => {
  it('is its own VPC, outside the main VPC range', () => {
    const vpcs = all.filter(([, r]) => r.Type === 'AWS::EC2::VPC');
    const cidrs = vpcs.map(([, r]) => r.Properties?.CidrBlock);
    expect(cidrs).toContain('10.30.0.0/23');
    expect(cidrs).toContain('10.10.0.0/16');
  });

  it('routes runner subnets only to the firewall endpoint, never to an IGW, NAT or main VPC', () => {
    const routes = byType('AWS::EC2::Route').map(props);
    const runnerDefaults = routes.filter((r) =>
      JSON.stringify(r.RouteTableId).includes('RunnerNetworkVpcrunner'),
    );
    expect(runnerDefaults.length).toBeGreaterThan(0);
    for (const r of runnerDefaults) {
      expect(r.DestinationCidrBlock).toBe('0.0.0.0/0');
      expect(r.VpcEndpointId).toBeDefined();
      // Looked up per AZ from DescribeFirewall, never by list position.
      expect(JSON.stringify(r.VpcEndpointId)).toContain('EndpointOf');
      expect(r.GatewayId).toBeUndefined();
      expect(r.NatGatewayId).toBeUndefined();
    }
    expect(routes.some((r) => JSON.stringify(r).includes('10.10.'))).toBe(false);
  });

  it('allows exactly the shared domain list on SNI, default drop and alert', () => {
    const groups = byType('AWS::NetworkFirewall::RuleGroup').map(props);
    const list = groups
      .map((g) => g.RuleGroup.RulesSource.RulesSourceList)
      .find((l) => l !== undefined);
    expect(list.GeneratedRulesType).toBe('ALLOWLIST');
    expect(list.TargetTypes).toEqual(['TLS_SNI']);
    expect(list.Targets).toEqual(AUTO_EGRESS_DOMAINS.map((d) => `.${d}`));
    const policy = props(byType('AWS::NetworkFirewall::FirewallPolicy')[0]).FirewallPolicy;
    expect(policy.StatefulDefaultActions).toEqual([
      'aws:drop_established',
      'aws:alert_established',
    ]);
    expect(policy.StatefulEngineOptions.RuleOrder).toBe('STRICT_ORDER');
  });

  it('logs alerts and flows', () => {
    const cfg = props(byType('AWS::NetworkFirewall::LoggingConfiguration')[0]);
    const types = cfg.LoggingConfiguration.LogDestinationConfigs.map(
      (d: { LogType: string }) => d.LogType,
    );
    expect(types.sort()).toEqual(['ALERT', 'FLOW']);
  });

  it('DNS Firewall allows the list, ends in block-all NODATA and fails closed', () => {
    const lists = byType('AWS::Route53Resolver::FirewallDomainList').map(props);
    const allow = lists.find((l) => l.Domains.includes('greenhouse.io'));
    const block = lists.find((l) => l.Domains.length === 1 && l.Domains[0] === '*');
    for (const d of AUTO_VENDOR_DOMAINS) {
      expect(allow?.Domains).toContain(d);
      expect(allow?.Domains).toContain(`*.${d}`);
    }
    expect(block).toBeDefined();
    const rules = props(byType('AWS::Route53Resolver::FirewallRuleGroup')[0]).FirewallRules;
    const sorted = [...rules].sort((a, b) => a.Priority - b.Priority);
    expect(sorted.map((r) => r.Action)).toEqual(['ALLOW', 'BLOCK']);
    expect(sorted[1].BlockResponse).toBe('NODATA');
    expect(props(byType('AWS::Route53Resolver::FirewallConfig')[0]).FirewallFailOpen).toBe(
      'DISABLED',
    );
    expect(byType('AWS::Route53Resolver::ResolverQueryLoggingConfigAssociation')).toHaveLength(1);
  });
});

describe('egress guard', () => {
  it('drops non-TCP and non-443 traffic before anything can allow it', () => {
    const policy = props(byType('AWS::NetworkFirewall::FirewallPolicy')[0]).FirewallPolicy;
    const refs = [...policy.StatefulRuleGroupReferences].sort(
      (a: any, b: any) => a.Priority - b.Priority,
    );
    const groups = byType('AWS::NetworkFirewall::RuleGroup').map(props);
    const guard = groups.find((g) =>
      String(g.RuleGroup.RulesSource.RulesString).includes('sid:10'),
    );
    expect(guard).toBeDefined();
    const text: string = guard?.RuleGroup.RulesSource.RulesString;
    for (const rule of [
      'drop udp',
      'drop icmp',
      'drop tcp $HOME_NET any -> any !443',
      'ip_proto:!TCP',
    ])
      expect(text).toContain(rule);
    expect(refs[0].Priority).toBe(0);
    expect(JSON.stringify(refs[0].ResourceArn)).toContain('EgressGuard');
  });

  it('gives the runner SG only 443 out', () => {
    const sg = byType('AWS::EC2::SecurityGroup')
      .map(props)
      .find((g) => JSON.stringify(g).includes('Auto runner tasks'));
    expect(sg?.SecurityGroupIngress).toBeUndefined();
    const egress = [...(sg?.SecurityGroupEgress ?? [])];
    expect(egress.length).toBeGreaterThan(0);
    for (const e of egress) {
      expect(e.FromPort).toBe(443);
      expect(e.ToPort).toBe(443);
      expect(e.IpProtocol).toBe('tcp');
    }
  });
});

describe('shared allowlist helpers', () => {
  it('derives every layer from the one list', () => {
    expect(firewallTargets(['a.io'])).toEqual(['.a.io']);
    expect(dnsAllowList(['a.io'], 'us-east-1', ['x.example'])).toEqual(
      expect.arrayContaining(['a.io', '*.a.io', 'x.example', 'logs.us-east-1.amazonaws.com']),
    );
  });
});
