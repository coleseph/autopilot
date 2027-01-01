/**
 * T-891: the deploy role's permissions file, against every stack of every environment with every
 * optional part switched on. A new resource type from a new service fails here, not on a first deploy.
 */
import { Template } from 'aws-cdk-lib/assertions';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  cfnExecPolicy,
  cfnExecPolicyJson,
  IAM_NAME_PREFIXES,
  SERVICE_BY_NAMESPACE,
} from '../src/cfn-exec-policy.js';
import {
  allStacks,
  asArray,
  build,
  GMAIL_CONTEXT,
  nestedStacks,
  RUNNER_CONTEXT,
  SERVICES_CONTEXT,
  TEST_CONTEXT,
} from './helpers.js';

const acm = (account: string, n: string): string =>
  `arn:aws:acm:us-east-1:${account}:certificate/${n}`;
const environment = (env: string, account: string): Record<string, string> => ({
  [`${env}Domain`]: `${env}.example.test`,
  [`${env}CertificateArn`]: acm(account, 'a'),
  [`${env}AdminCertificateArn`]: acm(account, 'b'),
  [`${env}WorkosClientId`]: 'client_candidate1',
  [`${env}WorkosStaffOrgId`]: 'org_test',
  [`${env}StaffEmailDomain`]: 'example.test',
  [`${env}EmployerWorkosClientId`]: 'client_employer01',
  [`${env}MailDomain`]: 'mail.example.test',
  [`${env}JobMailDomain`]: `${env}.replies.test`,
});

const everything = {
  ...TEST_CONTEXT,
  ...SERVICES_CONTEXT,
  ...RUNNER_CONTEXT,
  ...GMAIL_CONTEXT,
  stagingAccount: '333333333333',
  ...environment('dev', '111111111111'),
  ...environment('staging', '333333333333'),
  ...environment('prod', '222222222222'),
};

type Res = { Type: string; Properties?: Record<string, unknown> };
type Tpl = { Resources: Record<string, Res>; Parameters?: Record<string, { Type: string }> };

const built = build(everything);
const templates = allStacks(built)
  .flatMap((s) => [s, ...nestedStacks(s)])
  .map((s) => [s.stackName, Template.fromStack(s).toJSON() as Tpl] as const);

const policy = cfnExecPolicy();
const allowed = new Set(
  policy.Statement.filter((s) => s.Effect === 'Allow')
    .flatMap((s) => asArray(s.Action))
    .map((a) => a.split(':')[0]),
);

/** The IAM service a resource type needs; custom resources run as Lambda functions. */
function serviceOf(type: string): string {
  if (type.startsWith('Custom::') || type === 'AWS::CloudFormation::CustomResource')
    return 'lambda';
  const namespace = type.split('::')[1] ?? '';
  return SERVICE_BY_NAMESPACE[namespace] ?? `unmapped:${type}`;
}

describe('the CloudFormation execution policy (T-891)', () => {
  it('the synth under test holds every environment with its services, mail and the Auto runner', () => {
    const names = templates.map(([n]) => n);
    for (const env of ['dev', 'staging', 'prod'])
      for (const part of ['platform', 'ci', 'services', 'mail', 'job-mail'])
        expect(names).toContain(`Autopilot-${env}-${part}`);
    expect(
      templates.some(([, t]) =>
        Object.values(t.Resources).some((r) => r.Type === 'AWS::NetworkFirewall::Firewall'),
      ),
    ).toBe(true);
  });

  it('T-891 AC 1: allows the service of every resource type in every stack', () => {
    const missing = new Set<string>();
    for (const [name, t] of templates) {
      for (const r of Object.values(t.Resources)) {
        const service = serviceOf(r.Type);
        if (!allowed.has(service)) missing.add(`${name}: ${r.Type} needs ${service}`);
      }
      // Parameters resolved from SSM are read with the same role.
      for (const p of Object.values(t.Parameters ?? {}))
        if (p.Type.startsWith('AWS::SSM::') && !allowed.has('ssm')) missing.add(`${name}: ssm`);
    }
    expect([...missing]).toEqual([]);
  });

  it('T-891 AC 2: denies creating IAM users and access keys', () => {
    const denied = policy.Statement.filter(
      (s) => s.Effect === 'Deny' && s.Resource === '*',
    ).flatMap((s) => (s.Condition === undefined ? asArray(s.Action) : []));
    expect(denied).toEqual(expect.arrayContaining(['iam:CreateUser', 'iam:CreateAccessKey']));
  });

  it('T-891 AC 2: allows IAM only on Autopilot names, the GitHub provider and service-linked roles', () => {
    for (const s of policy.Statement.filter((x) => x.Effect === 'Allow')) {
      const actions = asArray(s.Action);
      if (!actions.some((a) => a.startsWith('iam:'))) continue;
      expect(actions).not.toContain('iam:*');
      for (const resource of asArray(s.Resource))
        expect(resource).toMatch(
          /^arn:aws:iam::\*:((role|policy|instance-profile)\/[Aa]utopilot-\*|oidc-provider\/token\.actions\.githubusercontent\.com|role\/aws-service-role\/\*)$/u,
        );
    }
  });

  it('T-891 AC 2: every role, policy and profile the stacks name fits those prefixes', () => {
    const fits = (n: string): boolean => IAM_NAME_PREFIXES.some((p) => n.startsWith(p));
    // A generated name starts with the stack's name; a nested stack's starts with its parent's.
    for (const stack of allStacks(built)) expect(fits(stack.stackName), stack.stackName).toBe(true);
    for (const [name, t] of templates) {
      for (const r of Object.values(t.Resources)) {
        for (const key of ['RoleName', 'ManagedPolicyName', 'InstanceProfileName']) {
          const fixed = r.Type.startsWith('AWS::IAM::') ? r.Properties?.[key] : undefined;
          if (typeof fixed === 'string') expect(fits(fixed), `${name}: ${fixed}`).toBe(true);
        }
      }
    }
  });

  it('cannot widen itself or attach an administrator policy', () => {
    const json = cfnExecPolicyJson();
    expect(json).toContain('DenyChangingThisPolicy');
    expect(json).toContain('arn:aws:iam::aws:policy/AdministratorAccess');
  });

  it('fits the size limit of a managed policy (6144 characters without spaces)', () => {
    expect(JSON.stringify(policy).length).toBeLessThanOrEqual(6144);
  });

  it('the committed file is generated from cfn-exec-policy.ts', () => {
    const file = readFileSync(new URL('../org/cfn-exec.policy.json', import.meta.url), 'utf8');
    expect(JSON.parse(file)).toEqual(JSON.parse(cfnExecPolicyJson()));
  });
});
