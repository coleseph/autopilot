/**
 * T-409 part 3b-2a (docs/design/T-409-3b.md): the runner-only VPC has no route to the main VPC and
 * no internet gateway route from its runner subnets; its only default route is the Network
 * Firewall endpoint; the firewall allows exactly the shared domain list (default drop and alert,
 * logged); DNS Firewall allows the same names, blocks everything else and fails closed.
 */
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- CloudFormation JSON is untyped */
import {
  AUTO_ASSET_DOMAINS,
  AUTO_MAX_CONCURRENT_ATTEMPTS_PER_VENDOR,
  AUTO_VENDOR_DOMAINS,
  AUTO_VENDOR_EGRESS,
  AUTO_VENDORS,
} from '@autopilot/contracts/auto-egress';
import { describe, expect, it } from 'vitest';
import {
  dnsAllowList,
  firewallTargets,
  VENDOR_SUBNET_MASK,
  vendorNetVar,
  vendorPinRules,
} from '../src/constructs/runner-network.js';
import { build, allResources, RUNNER_CONTEXT, type CfnResource } from './helpers.js';

const built = build(RUNNER_CONTEXT);
const all = allResources(built.stacks.dev.platform);
const byType = (t: string, idPrefix = 'RunnerNetwork'): CfnResource[] =>
  all.filter(([id, r]) => r.Type === t && id.startsWith(idPrefix)).map(([, r]) => r);
const props = (r: CfnResource | undefined): Record<string, any> => (r?.Properties ?? {}) as never;

describe('runner network', () => {
  it('is its own VPC, outside the main VPC range', () => {
    const vpcs = all.filter(([, r]) => r.Type === 'AWS::EC2::VPC');
    const cidrs = vpcs.map(([, r]) => r.Properties?.CidrBlock);
    expect(cidrs).toContain('10.30.0.0/19');
    expect(cidrs).toContain('10.10.0.0/16');
  });

  it('routes runner subnets only to the firewall endpoint, never to an IGW, NAT or main VPC', () => {
    const routes = byType('AWS::EC2::Route').map(props);
    const runnerDefaults = routes.filter((r) =>
      JSON.stringify(r.RouteTableId).includes('RunnerNetworkVpcrunner'),
    );
    // One default route per vendor subnet per zone built (3 vendors, one zone: T-759), nothing
    // else in those tables.
    expect(runnerDefaults).toHaveLength(AUTO_VENDORS.length);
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

  it('CO-17: pins each vendor subnet to that vendor exact hosts on SNI, default drop and alert', () => {
    const groups = byType('AWS::NetworkFirewall::RuleGroup').map(props);
    const pin: Record<string, any> =
      groups.find((g) => String(g.RuleGroup.RulesSource.RulesString).includes('tls.sni')) ?? {};
    expect(pin.RuleGroup).toBeDefined();
    expect(groups.some((g) => g.RuleGroup.RulesSource.RulesSourceList !== undefined)).toBe(false);
    expect(pin.RuleGroup.RulesSource.RulesString).toBe(vendorPinRules());
    const ipSets: Record<string, { Definition: unknown[] }> = pin.RuleGroup.RuleVariables.IPSets;
    expect(Object.keys(ipSets).sort()).toEqual(AUTO_VENDORS.map(vendorNetVar).sort());
    for (const v of AUTO_VENDORS) expect(ipSets[vendorNetVar(v)]?.Definition).toHaveLength(1);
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
    const allow = lists.find((l) => l.Domains.length > 1);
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

/** The pass rules of one vendor, parsed: [kind, value] per rule. */
function rulesOf(vendor: (typeof AUTO_VENDORS)[number]): { exact: string[]; wildcard: string[] } {
  const lines = vendorPinRules()
    .split('\n')
    .filter((l) => l.startsWith(`pass tls $${vendorNetVar(vendor)} `));
  const exact: string[] = [];
  const wildcard: string[] = [];
  for (const l of lines) {
    const host = /content:"([^"]+)"/u.exec(l)?.[1] ?? '';
    if (l.includes('dotprefix;')) wildcard.push(host);
    else exact.push(host);
  }
  return { exact, wildcard };
}

describe('CO-17 vendor pin rules', () => {
  const text = vendorPinRules();
  const lines = text.split('\n');

  it('every rule passes only TLS to 443 from one vendor net, to the server, case-insensitively', () => {
    expect(lines.length).toBe(
      AUTO_VENDORS.reduce(
        (n, v) => n + AUTO_VENDOR_EGRESS[v].hosts.length + AUTO_ASSET_DOMAINS.length,
        0,
      ),
    );
    for (const l of lines) {
      expect(l).toMatch(
        /^pass tls \$(GREENHOUSE|LEVER|ASHBY)_NET any -> \$EXTERNAL_NET 443 \(tls\.sni; /u,
      );
      expect(l).toContain(' nocase; flow:to_server, established;');
      expect(l).not.toContain('isdataat');
    }
    const sids = lines.map((l) => /sid:(\d+);/u.exec(l)?.[1]);
    expect(new Set(sids).size).toBe(lines.length);
  });

  it('anchors every exact host at both ends, so prefix and suffix lookalikes never match', () => {
    for (const l of lines.filter((x) => !x.includes('dotprefix;')))
      expect(l).toMatch(/tls\.sni; content:"[a-z0-9.-]+"; startswith; endswith; nocase;/u);
    for (const l of lines.filter((x) => x.includes('dotprefix;')))
      expect(l).toMatch(/tls\.sni; dotprefix; content:"\.[a-z0-9.-]+"; endswith; nocase;/u);
  });

  it('gives each vendor exactly its own hosts and the shared assets, never another vendor host', () => {
    for (const v of AUTO_VENDORS) {
      const { exact, wildcard } = rulesOf(v);
      expect(exact).toEqual([...AUTO_VENDOR_EGRESS[v].hosts]);
      expect(wildcard).toEqual(AUTO_ASSET_DOMAINS.map((d) => `.${d}`));
      for (const other of AUTO_VENDORS.filter((o) => o !== v))
        for (const h of AUTO_VENDOR_EGRESS[other].hosts) expect(exact).not.toContain(h);
    }
  });

  it('lists only hosts under the vendor domains, lowercase, every target among the hosts', () => {
    for (const v of AUTO_VENDORS) {
      const { targets, hosts } = AUTO_VENDOR_EGRESS[v];
      for (const t of targets) expect(hosts).toContain(t);
      for (const h of hosts) {
        expect(h).toBe(h.toLowerCase());
        expect(AUTO_VENDOR_DOMAINS.some((d) => h.endsWith(`.${d}`))).toBe(true);
      }
    }
  });

  it('a lookalike, a case variant or a trailing dot is not one of the exact hosts', () => {
    // Suricata compares the SNI buffer; startswith+endswith on the content means equality, and
    // nocase covers the case variant. These names must therefore never be listed themselves.
    const all = AUTO_VENDORS.flatMap((v) => AUTO_VENDOR_EGRESS[v].hosts);
    for (const bad of [
      'evilboards.greenhouse.io',
      'boards.greenhouse.io.evil.com',
      'jobs.lever.co.attacker.net',
      'xjobs.ashbyhq.com',
    ])
      expect(all).not.toContain(bad);
  });
});

describe('CO-17 vendor subnet capacity', () => {
  it('each vendor subnet in one AZ holds the per-vendor concurrency cap', () => {
    const usable = 2 ** (32 - VENDOR_SUBNET_MASK) - 5;
    expect(usable).toBeGreaterThanOrEqual(AUTO_MAX_CONCURRENT_ATTEMPTS_PER_VENDOR);
    const subnets = byType('AWS::EC2::Subnet').map(props);
    for (const v of AUTO_VENDORS) {
      const mine = subnets.filter((sn) => JSON.stringify(sn.Tags).includes(`runner-${v}`));
      expect(mine, v).toHaveLength(1);
      for (const sn of mine)
        expect(sn.CidrBlock).toMatch(new RegExp(`/${String(VENDOR_SUBNET_MASK)}$`, 'u'));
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
