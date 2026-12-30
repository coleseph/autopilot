/**
 * T-702 part 4a: what the GitHub deploy role may do besides assuming the CDK roles (design section 8.4).
 */
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { build } from './helpers.js';

type Statement = {
  Sid?: string;
  Effect: string;
  Action: string | string[];
  Resource: unknown;
  Condition?: Record<string, unknown>;
};

const built = build();

function statements(env: 'dev' | 'prod'): Statement[] {
  const t = Template.fromStack(built.stacks[env].ci);
  const policies = Object.values(t.findResources('AWS::IAM::Policy')) as {
    Properties: { PolicyDocument: { Statement: Statement[] } };
  }[];
  return policies.flatMap((p) => p.Properties.PolicyDocument.Statement);
}

const bySid = (env: 'dev' | 'prod', sid: string): Statement => {
  const s = statements(env).find((x) => x.Sid === sid);
  if (s === undefined) throw new Error(`no statement ${sid}`);
  return s;
};
const actions = (s: Statement): string[] => (Array.isArray(s.Action) ? s.Action : [s.Action]);
const resources = (s: Statement): string[] =>
  (Array.isArray(s.Resource) ? s.Resource : [s.Resource]).map((r) => JSON.stringify(r));

// The first Template.fromStack synthesizes the whole app, which takes longer than 5 s on CI runners.
describe.each(['dev', 'prod'] as const)('%s deploy role', { timeout: 60_000 }, (env) => {
  it('has no action wildcard and allows only', () => {
    for (const s of statements(env).filter((x) => x.Sid !== 'DenyServiceConnectTlsKeys')) {
      expect(s.Effect).toBe('Allow');
      for (const a of actions(s)) expect(a, a).not.toMatch(/\*/);
    }
  });

  it('never reads the Service Connect TLS key secrets (V12.3.3)', () => {
    const [policy] = Object.values(
      Template.fromStack(built.stacks[env].ci).findResources('AWS::IAM::ManagedPolicy'),
    );
    const doc = (policy as { Properties: { PolicyDocument: { Statement: Statement[] } } })
      .Properties.PolicyDocument.Statement;
    expect(doc).toHaveLength(1);
    expect(doc[0]?.Effect).toBe('Deny');
    expect(actions(doc[0] as Statement)).toEqual(['secretsmanager:GetSecretValue']);
    expect(resources(doc[0] as Statement)).toEqual([
      '"arn:aws:secretsmanager:*:*:secret:ecs-sc!*"',
    ]);
  });

  it('pushes only to the seven autopilot repositories of its own account', () => {
    const repos = resources(bySid(env, 'EcrPushImages'));
    expect(repos).toHaveLength(7);
    for (const r of repos)
      expect(r).toMatch(/:repository\/autopilot\/(api|workers|web|employer|admin|clamav|runner)/);
  });

  it('runs only its own migrate task definition, on its own cluster, and passes only the migrate roles to ECS', () => {
    const run = bySid(env, 'RunMigrateTask');
    expect(resources(run)[0]).toContain(`task-definition/autopilot-${env}-migrate:*`);
    expect(JSON.stringify(run.Condition)).toContain(`cluster/autopilot-${env}`);
    const pass = bySid(env, 'PassMigrateRoles');
    expect(resources(pass)).toHaveLength(2);
    for (const r of resources(pass))
      expect(r).toMatch(new RegExp(`role/autopilot-${env}-migrate-(exec|task)"`));
    expect(JSON.stringify(pass.Condition)).toContain('ecs-tasks.amazonaws.com');
  });

  it('reads the migrate log group, the platform outputs and writes only its own deploy parameters', () => {
    expect(resources(bySid(env, 'ReadMigrateLogs'))[0]).toContain(
      `log-group:/autopilot/${env}/migrate`,
    );
    expect(resources(bySid(env, 'ReadStackOutputs'))[0]).toContain(`Autopilot-${env}-platform`);
    const ssm = bySid(env, 'LastGoodDigests');
    expect(resources(ssm)[0]).toContain(`parameter/autopilot/${env}/deploy/*`);
    expect(actions(ssm).sort()).toEqual(['ssm:GetParameter', 'ssm:PutParameter']);
  });

  it('names no other environment', () => {
    const other = env === 'dev' ? 'prod' : 'dev';
    expect(JSON.stringify(statements(env))).not.toContain(`autopilot-${other}`);
    expect(JSON.stringify(statements(env))).not.toContain(`/autopilot/${other}/`);
  });
});
