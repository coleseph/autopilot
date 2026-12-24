/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- CloudFormation JSON is untyped */
/**
 * T-409 part 3b-2b (docs/design/T-409-3b.md): the attempt API is reachable by runners only over
 * PrivateLink: internal ALB forwarding one path, internal NLB, an endpoint service for this account
 * only, an interface endpoint with a private name in the runner VPC. The public WAF also blocks
 * `/v1/internal/`, and a firewall drop alarm exists.
 */
import { describe, expect, it } from 'vitest';
import { build, allResources, RUNNER_CONTEXT, TEST_CONTEXT } from './helpers.js';

const all = allResources(build(RUNNER_CONTEXT).stacks.dev.platform);
const ofType = (t: string, prefix = ''): Record<string, any>[] =>
  all.filter(([id, r]) => r.Type === t && id.startsWith(prefix)).map(([, r]) => r.Properties ?? {});

describe('attempt API private path', () => {
  it('has internal load balancers only', () => {
    const lbs = ofType('AWS::ElasticLoadBalancingV2::LoadBalancer', 'AttemptApi');
    expect(lbs).toHaveLength(2);
    for (const lb of lbs) expect(lb.Scheme).toBe('internal');
  });

  it('forwards only the attempt path; everything else is 404', () => {
    const rules = ofType('AWS::ElasticLoadBalancingV2::ListenerRule', 'AttemptApi');
    expect(rules).toHaveLength(1);
    expect(JSON.stringify(rules[0]?.Conditions)).toContain('/v1/internal/auto-attempt/*');
    const listeners = ofType('AWS::ElasticLoadBalancingV2::Listener', 'AttemptApi').filter(
      (l) => l.Port === 443 && l.Protocol === 'HTTPS',
    );
    expect(listeners[0]?.DefaultActions[0].FixedResponseConfig.StatusCode).toBe('404');
  });

  it('shares the endpoint service with this account only, no acceptance step', () => {
    const svc = ofType('AWS::EC2::VPCEndpointService')[0];
    expect(svc?.AcceptanceRequired).toBe(false);
    const perms = ofType('AWS::EC2::VPCEndpointServicePermissions')[0];
    expect(JSON.stringify(perms?.AllowedPrincipals)).toContain(':root');
    expect(JSON.stringify(perms?.AllowedPrincipals)).not.toContain('"*"');
  });

  it('resolves the attempt host privately in the runner VPC only', () => {
    const zones = ofType('AWS::Route53::HostedZone');
    const zone = zones.find((z) => z.Name === 'api.internal.example.');
    expect(zone?.VPCs).toHaveLength(1);
    expect(ofType('AWS::EC2::VPCEndpoint', 'AttemptApi')[0]?.PrivateDnsEnabled).toBe(false);
  });

  it('puts the runner task security group in the runner VPC', () => {
    const sgs = ofType('AWS::EC2::SecurityGroup', 'RunnerNetworkRunnerSg');
    expect(JSON.stringify(sgs[0]?.VpcId)).toContain('RunnerNetworkVpc');
  });

  it('admits only the NLB to the internal ALB, and only the runner endpoint to the NLB', () => {
    const sgs = all.filter(
      ([id, r]) => r.Type === 'AWS::EC2::SecurityGroup' && id.startsWith('AttemptApi'),
    );
    const alb = sgs.find(([id]) => id.startsWith('AttemptApiAlbSg'))?.[1].Properties ?? {};
    expect(JSON.stringify(alb.SecurityGroupIngress ?? [])).not.toContain('CidrIp');
    const ingress = all
      .filter(([, r]) => r.Type === 'AWS::EC2::SecurityGroupIngress')
      .map(([, r]) => r.Properties ?? {})
      .filter((p) => JSON.stringify(p.GroupId).includes('AttemptApiAlbSg'));
    expect(ingress).toHaveLength(1);
    expect(JSON.stringify(ingress[0]?.SourceSecurityGroupId)).toContain('AttemptApiNlbSg');
    const nlb = sgs.find(([id]) => id.startsWith('AttemptApiNlbSg'))?.[1].Properties ?? {};
    expect(nlb.SecurityGroupIngress).toEqual([
      expect.objectContaining({ CidrIp: '10.30.0.0/23', FromPort: 443, ToPort: 443 }),
    ]);
    const lbs = all.filter(([, r]) => r.Type === 'AWS::ElasticLoadBalancingV2::LoadBalancer');
    const nlbRes = lbs.find(([, r]) => r.Properties?.Type === 'network')?.[1].Properties ?? {};
    expect(nlbRes.SecurityGroups).toBeDefined();
  });

  it('refuses to build without the internal certificate', () => {
    expect(() =>
      build({ ...TEST_CONTEXT, devAutoRunnerApiUrl: 'https://a.internal.example' }),
    ).toThrow(/AutoRunnerApiCertificateArn/u);
  });
});

describe('public edge and alarms', () => {
  it('WAF blocks /v1/internal/ after decoding and normalising the path', () => {
    const acl = ofType('AWS::WAFv2::WebACL')[0];
    const rule = acl?.Rules.find((r: any) => r.Name === 'BlockInternalPaths');
    expect(rule.Action).toEqual({ Block: {} });
    const stmt = rule.Statement.ByteMatchStatement;
    expect(stmt.SearchString).toBe('/v1/internal/');
    expect(stmt.TextTransformations.map((t: any) => t.Type)).toEqual([
      'URL_DECODE',
      'LOWERCASE',
      'NORMALIZE_PATH',
    ]);
  });

  it('alarms on Network Firewall drops', () => {
    const alarms = ofType('AWS::CloudWatch::Alarm', 'RunnerNetwork');
    expect(alarms[0]?.MetricName).toBe('FirewallDrops');
    expect(alarms[0]?.AlarmActions).toBeDefined();
  });
});
