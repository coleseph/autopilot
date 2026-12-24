/**
 * T-512 CO-15 (docs/design/T-512.md section 6): the break-glass network path and the organization
 * SCP. The bastion takes no inbound traffic, reaches only the SSM endpoints and Postgres, and holds
 * nothing but the SSM agent's channel; the break-glass role may only port-forward through it. Every
 * principal that may mint a database token matches the SCP's exemptions.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BASTION_SESSION_DOCUMENT } from '../src/constructs/bastion.js';
import {
  BREAKGLASS_ROLE_NAME_PATTERN,
  databaseAccessScp,
  databaseAccessScpJson,
  DEPLOY_ROLE_NAME_PATTERNS,
  TASK_ROLE_NAME_PATTERN,
} from '../src/org-guardrails.js';
import { asArray, build, resources, type CfnResource } from './helpers.js';

const built = build();
const platforms = Object.values(built.stacks).map((s) => s.platform);

type Statement = {
  Sid?: string;
  Effect: string;
  Action: string | string[];
  Resource?: unknown;
  Condition?: Record<string, Record<string, unknown>>;
};
const policyStatements = (r: CfnResource): Statement[] =>
  asArray(
    (r.Properties?.['PolicyDocument'] as { Statement: Statement | Statement[] } | undefined)
      ?.Statement,
  );
const glob = (pattern: string): RegExp =>
  new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/gu, '\\$&').replace(/\*/gu, '.*')}$`, 'u');

describe.each(platforms.map((p) => [p.stackName, p] as const))('%s bastion', (_n, stack) => {
  const all = resources(stack);
  const one = (prefix: string, type: string): [string, CfnResource] => {
    const found = all.filter(([id, r]) => id.startsWith(prefix) && r.Type === type);
    expect(found).toHaveLength(1);
    return found[0] as [string, CfnResource];
  };
  const policiesFor = (roleId: string): Statement[] =>
    all
      .filter(
        ([, r]) =>
          r.Type === 'AWS::IAM::Policy' &&
          JSON.stringify(r.Properties?.['Roles']).includes(`"${roleId}"`),
      )
      .flatMap(([, r]) => policyStatements(r))
      // The deny every role carries (V12.3.3); a Deny can only narrow what these tests pin.
      .filter((s) => s.Sid !== 'DenyServiceConnectTlsKeys');

  it('takes no inbound traffic and reaches only the VPC endpoints and Postgres', () => {
    const [sgId, sg] = one('BastionSg', 'AWS::EC2::SecurityGroup');
    expect(sg.Properties?.['SecurityGroupIngress']).toBeUndefined();
    const ingress = all.filter(
      ([, r]) =>
        r.Type === 'AWS::EC2::SecurityGroupIngress' &&
        JSON.stringify(r.Properties?.['GroupId']).includes(sgId),
    );
    expect(ingress).toEqual([]);
    const egress = asArray(
      sg.Properties?.['SecurityGroupEgress'] as Record<string, unknown>[] | undefined,
    );
    expect(egress).toHaveLength(1);
    expect(egress[0]?.['FromPort']).toBe(443);
    expect(egress[0]?.['CidrIp']).toMatch(/^10\.\d+\.0\.0\/16$/u); // the VPC, where the endpoints are
    const toDb = all.filter(
      ([, r]) =>
        r.Type === 'AWS::EC2::SecurityGroupEgress' &&
        JSON.stringify(r.Properties?.['GroupId']).includes(sgId),
    );
    expect(toDb.map(([, r]) => r.Properties?.['FromPort'])).toEqual([5432]);
    expect(JSON.stringify(toDb[0]?.[1].Properties?.['DestinationSecurityGroupId'])).toMatch(
      /DatabaseSg/u,
    );
  });

  it('is private, IMDSv2-only, encrypted and monitored', () => {
    const [, inst] = one('BastionInstance', 'AWS::EC2::Instance');
    const p = inst.Properties ?? {};
    expect(p['Monitoring']).toBe(true);
    const nic = JSON.stringify(p['NetworkInterfaces']);
    expect(nic).toMatch(/NetworkVpcappSubnet/u);
    expect(nic).toMatch(/"AssociatePublicIpAddress":false/u);
    expect(JSON.stringify(p['BlockDeviceMappings'])).toMatch(/"Encrypted":true/u);
    const [, lt] = one('BastionInstanceLaunchTemplate', 'AWS::EC2::LaunchTemplate');
    expect(JSON.stringify(lt.Properties)).toMatch(/"HttpTokens":"required"/u);
  });

  it('holds only the SSM agent channel', () => {
    const [roleId] = one('BastionInstanceRole', 'AWS::IAM::Role');
    const actions = policiesFor(roleId).flatMap((s) => asArray(s.Action));
    for (const a of actions)
      expect(a).toMatch(/^(ssm:UpdateInstanceInformation|ssmmessages:|ec2messages:)/u);
    expect(actions.some((a) => a.includes('*'))).toBe(false);
  });

  it('lets the break-glass role port-forward through this bastion only, and end only its own sessions', () => {
    const [roleId] = one('BreakglassAccessRole', 'AWS::IAM::Role');
    const st = policiesFor(roleId);
    const start = st.filter((s) => asArray(s.Action).includes('ssm:StartSession'));
    expect(start).toHaveLength(1);
    const res = JSON.stringify(start[0]?.Resource);
    expect(res).toMatch(/BastionInstance/u);
    expect(res).toContain(`document/${BASTION_SESSION_DOCUMENT}`);
    expect(res).not.toMatch(/AWS-StartSSHSession|SSM-SessionManagerRunShell|InteractiveCommands/u);
    expect(start[0]?.Condition).toEqual({
      BoolIfExists: { 'ssm:SessionDocumentAccessCheck': 'true' },
    });
    const own = st.find((s) => s.Sid === 'OwnSessionsOnly');
    expect(own?.Condition).toEqual({
      StringLike: { 'ssm:resourceTag/aws:ssmmessages:session-id': ['${aws:userid}'] },
    });
    // Only the break-glass role may start a session anywhere in the stack.
    const starters = all.filter(
      ([, r]) =>
        r.Type === 'AWS::IAM::Policy' && JSON.stringify(r.Properties).includes('ssm:StartSession'),
    );
    expect(starters).toHaveLength(1);
  });

  it('every role that may mint a database token matches the SCP exemptions', () => {
    const exempt = [TASK_ROLE_NAME_PATTERN, BREAKGLASS_ROLE_NAME_PATTERN].map(glob);
    const holders = all
      .filter(
        ([, r]) =>
          r.Type === 'AWS::IAM::Policy' &&
          policyStatements(r).some(
            (s) => s.Effect === 'Allow' && asArray(s.Action).includes('rds-db:connect'),
          ),
      )
      .flatMap(([, r]) => asArray(r.Properties?.['Roles'] as { Ref: string }[]))
      .map((ref) => all.find(([id]) => id === ref.Ref)?.[1].Properties?.['RoleName']);
    expect(holders.length).toBeGreaterThanOrEqual(4); // api, workers, privacy workers, break-glass
    for (const name of holders) {
      expect(typeof name, 'a database login role must have a fixed name').toBe('string');
      expect(
        exempt.some((re) => re.test(name as string)),
        String(name),
      ).toBe(true);
    }
  });
});

describe('organization SCP (CO-15)', () => {
  it('the deploy exemption matches the GitHub deploy role the CI stacks create', () => {
    for (const { ci } of Object.values(built.stacks)) {
      const names = resources(ci)
        .filter(([, r]) => r.Type === 'AWS::IAM::Role')
        .map(([, r]) => r.Properties?.['RoleName'])
        .filter((n): n is string => typeof n === 'string');
      expect(
        names.some((n) => glob(DEPLOY_ROLE_NAME_PATTERNS[1]).test(n)),
        names.join(),
      ).toBe(true);
    }
  });

  it('the committed file is generated from org-guardrails.ts', () => {
    const file = readFileSync(new URL('../org/database-access.scp.json', import.meta.url), 'utf8');
    expect(JSON.parse(file)).toEqual(JSON.parse(databaseAccessScpJson()));
  });

  it('denies database login to all but the app and break-glass roles, changes to those roles to all but deploy, and the query editors to all', () => {
    const [login, roles, editors] = databaseAccessScp().Statement;
    expect(roles?.Action).toEqual(
      expect.arrayContaining([
        'iam:CreateRole',
        'iam:UpdateAssumeRolePolicy',
        'iam:PutRolePolicy',
        'iam:AttachRolePolicy',
      ]),
    );
    expect(roles?.Resource).toEqual([
      'arn:aws:iam::*:role/autopilot-*-task',
      'arn:aws:iam::*:role/autopilot-breakglass-*',
    ]);
    expect(roles?.Condition).toEqual({
      ArnNotLike: {
        'aws:PrincipalArn': [
          'arn:aws:iam::*:role/cdk-hnb659fds-cfn-exec-role-*',
          'arn:aws:iam::*:role/autopilot-*-github-deploy',
        ],
      },
    });
    expect(login?.Action).toEqual(['rds-db:connect']);
    expect(login?.Condition).toEqual({
      ArnNotLike: {
        'aws:PrincipalArn': [
          'arn:aws:iam::*:role/autopilot-*-task',
          'arn:aws:iam::*:role/autopilot-breakglass-*',
        ],
      },
    });
    expect(editors?.Condition).toBeUndefined();
    expect(editors?.Action).toEqual(['rds-data:*', 'sqlworkbench:*', 'dbqms:*']);
  });
});
