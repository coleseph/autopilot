/**
 * T-203 S1 / AC 3 (docs/design/T-203.md section 4.1): the resume extractor Lambda has no route
 * out, no egress, no data permissions and no secrets in its environment.
 */
import { describe, expect, it } from 'vitest';
import { asArray, build, resources, type CfnResource } from './helpers.js';

const built = build();
const platforms = Object.values(built.stacks).map((s) => s.platform);

type Statement = { Sid?: string; Effect: string; Action: string | string[]; Resource: unknown };

const fnOf = (all: [string, CfnResource][]) =>
  all.find(
    ([id, r]) => r.Type === 'AWS::Lambda::Function' && id.startsWith('ResumeSandboxFn'),
  )?.[1];

describe.each(platforms.map((p) => [p.stackName, p] as const))(
  '%s resume extractor',
  (_n, stack) => {
    const all = resources(stack);
    const fn = fnOf(all);
    const props = fn?.Properties ?? {};

    it('runs in the isolated data subnets behind a security group with no egress', () => {
      const vpc = props.VpcConfig as { SubnetIds: unknown[]; SecurityGroupIds: unknown[] };
      expect(vpc.SubnetIds.length).toBeGreaterThan(0);
      for (const s of vpc.SubnetIds) expect(JSON.stringify(s)).toMatch(/dataSubnet/u);
      const sgId = JSON.stringify(vpc.SecurityGroupIds[0]);
      const sg = all.find(([id]) => sgId.includes(id))?.[1];
      expect(sg?.Type).toBe('AWS::EC2::SecurityGroup');
      const egress = asArray(
        sg?.Properties?.SecurityGroupEgress as { CidrIp?: string; IpProtocol?: string }[],
      );
      // CDK's "allow nothing" marker rule is the only egress entry.
      expect(egress).toEqual([
        expect.objectContaining({ CidrIp: '255.255.255.255/32', IpProtocol: 'icmp' }),
      ]);
      expect(sg?.Properties?.SecurityGroupIngress).toBeUndefined();
      const standalone = all.filter(
        ([, r]) =>
          r.Type === 'AWS::EC2::SecurityGroupEgress' &&
          JSON.stringify(r.Properties).includes(sgId.slice(1, 30)),
      );
      expect(standalone).toEqual([]);
    });

    it('has an execution role limited to its own logs and VPC attachment', () => {
      const roleId = (props.Role as { 'Fn::GetAtt': [string, string] })['Fn::GetAtt'][0];
      const policies = all.filter(
        ([, r]) =>
          r.Type === 'AWS::IAM::Policy' &&
          JSON.stringify(r.Properties?.Roles).includes(`"${roleId}"`),
      );
      const actions = policies
        .flatMap(([, r]) =>
          asArray((r.Properties?.PolicyDocument as { Statement: Statement[] }).Statement),
        )
        .flatMap((s) => asArray(s.Action))
        .sort();
      expect(actions).toEqual(
        [
          'ec2:AssignPrivateIpAddresses',
          'ec2:CreateNetworkInterface',
          'ec2:DeleteNetworkInterface',
          'ec2:DescribeNetworkInterfaces',
          'ec2:UnassignPrivateIpAddresses',
          'logs:CreateLogStream',
          'logs:PutLogEvents',
        ].sort(),
      );
      const role = all.find(([id]) => id === roleId)?.[1];
      expect(role?.Properties?.ManagedPolicyArns).toBeUndefined();
    });

    it('carries no secrets or credentials in its environment and has hard limits', () => {
      // No environment at all: NODE_OPTIONS lives in the image (CKV_AWS_173 has nothing to check).
      expect(props.Environment).toBeUndefined();
      expect(props.Timeout).toBe(30);
      expect(props.MemorySize).toBe(1024);
      expect(props.ReservedConcurrentExecutions).toBe(10);
    });

    it('only the workers task role may invoke it, by exact ARN', () => {
      const invokers = all.filter(
        ([, r]) =>
          r.Type === 'AWS::IAM::Policy' &&
          JSON.stringify(r.Properties).includes('lambda:InvokeFunction') &&
          JSON.stringify(r.Properties).includes('ResumeSandboxFn'),
      );
      expect(invokers.map(([id]) => id)).toEqual([
        expect.stringMatching(/^ComputeWorkersTaskRole/u),
      ]);
      const stmt = asArray(
        (invokers[0]?.[1].Properties?.PolicyDocument as { Statement: Statement[] }).Statement,
      ).find((s) => s.Sid === 'InvokeResumeExtractor');
      expect(JSON.stringify(stmt?.Resource)).not.toContain(':*');
    });
  },
);
