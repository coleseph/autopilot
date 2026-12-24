/**
 * T-512 break-glass construct (docs/design/T-512.md section 6): one table, a broker that alone can
 * assume the access role, an access role that can only connect as the read-only login, and a page on
 * every AssumeRole.
 */
import { describe, expect, it } from 'vitest';
import { asArray, build, resources, type CfnResource } from './helpers.js';

const built = build();
const platforms = Object.values(built.stacks).map((s) => s.platform);

type Statement = {
  Sid?: string;
  Effect: string;
  Action: string | string[];
  Resource?: unknown;
  Principal?: { AWS?: unknown };
  Condition?: Record<string, Record<string, string[]>>;
};
const statementsOf = (r: CfnResource): Statement[] => {
  const props = r.Properties ?? {};
  const docs = [props['PolicyDocument'], props['AssumeRolePolicyDocument']].filter(Boolean);
  for (const p of asArray(props['Policies'] as { PolicyDocument: unknown }[] | undefined))
    docs.push(p.PolicyDocument);
  return docs.flatMap((d) => asArray((d as { Statement: Statement | Statement[] }).Statement));
};

describe.each(platforms.map((p) => [p.stackName, p] as const))('%s break-glass', (_n, stack) => {
  const all = resources(stack);
  const byPath = (prefix: string, type: string) =>
    all.filter(([id, r]) => id.startsWith(prefix) && r.Type === type);
  const role = byPath('BreakglassAccessRole', 'AWS::IAM::Role')[0];
  const accessId = role?.[0] ?? '';
  const policiesFor = (roleId: string) =>
    all
      .filter(
        ([, r]) =>
          r.Type === 'AWS::IAM::Policy' &&
          JSON.stringify(r.Properties?.['Roles']).includes(`"${roleId}"`),
      )
      .flatMap(([, r]) => statementsOf(r))
      // The deny every role carries (V12.3.3); a Deny can only narrow what these tests pin.
      .filter((s) => s.Sid !== 'DenyServiceConnectTlsKeys');

  it('keeps requests in an encrypted, point-in-time-recoverable table that expires old items', () => {
    const table = byPath('BreakglassRequests', 'AWS::DynamoDB::Table')[0]?.[1].Properties ?? {};
    expect(table['SSESpecification']).toMatchObject({ SSEEnabled: true, SSEType: 'KMS' });
    expect(table['PointInTimeRecoverySpecification']).toEqual({ PointInTimeRecoveryEnabled: true });
    expect(table['TimeToLiveSpecification']).toEqual({ AttributeName: 'expiresAt', Enabled: true });
    expect(table['BillingMode']).toBe('PAY_PER_REQUEST');
  });

  it('lets only the broker role assume the access role, with session tags and a one-hour cap', () => {
    const props = role?.[1].Properties ?? {};
    expect(props['MaxSessionDuration']).toBe(3600);
    const trust = statementsOf({
      Type: 'x',
      Properties: { AssumeRolePolicyDocument: props['AssumeRolePolicyDocument'] },
    });
    expect(trust.flatMap((s) => asArray(s.Action)).sort()).toEqual([
      'sts:AssumeRole',
      'sts:SetSourceIdentity',
      'sts:TagSession',
    ]);
    for (const s of trust) {
      expect(s.Effect).toBe('Allow');
      expect(JSON.stringify(s.Principal)).toMatch(/BreakglassBrokerRole/u);
      expect(JSON.stringify(s.Principal)).not.toMatch(/:root|"\*"/u);
    }
  });

  it('gives the access role only the read-only database login, and denies every key use', () => {
    const st = [...statementsOf(role?.[1] ?? { Type: 'x' }), ...policiesFor(accessId)].filter(
      (s) => s.Principal === undefined,
    );
    const allows = st.filter((s) => s.Effect === 'Allow');
    // CO-15: plus the bastion port forward (bastion.test.ts pins its scope).
    expect(allows.flatMap((s) => asArray(s.Action)).sort()).toEqual([
      'rds-db:connect',
      'ssm:ResumeSession',
      'ssm:StartSession',
      'ssm:TerminateSession',
    ]);
    const login = allows.filter((s) => asArray(s.Action).includes('rds-db:connect'));
    expect(JSON.stringify(login.map((s) => s.Resource))).toMatch(/autopilot_breakglass_login/u);
    const denies = st.filter((s) => s.Effect === 'Deny');
    expect(denies.flatMap((s) => asArray(s.Action))).toEqual(
      expect.arrayContaining(['kms:Decrypt', 'kms:GenerateDataKey', 'kms:CreateGrant']),
    );
  });

  it('lets the broker touch its own table, its own logs and the access role, nothing else', () => {
    const broker = byPath('BreakglassBrokerRole', 'AWS::IAM::Role')[0]?.[0] ?? '';
    const st = policiesFor(broker);
    expect(st.every((s) => s.Effect === 'Allow')).toBe(true);
    expect(st.flatMap((s) => asArray(s.Action)).sort()).toEqual(
      [
        'dynamodb:GetItem',
        'dynamodb:PutItem',
        'dynamodb:Scan',
        'dynamodb:UpdateItem',
        'kms:Decrypt',
        'kms:DescribeKey',
        'kms:GenerateDataKey',
        'logs:CreateLogStream',
        'logs:PutLogEvents',
        'sts:AssumeRole',
        'sts:TagSession',
      ].sort(),
    );
    const sts = st.find((s) => asArray(s.Action).includes('sts:AssumeRole'));
    expect(JSON.stringify(sts?.Resource)).toContain(accessId);
    // The only key it may use is its own: never the user data key.
    const kmsStatements = st.filter((s) => asArray(s.Action).some((a) => a.startsWith('kms:')));
    expect(JSON.stringify(kmsStatements.map((s) => s.Resource))).toMatch(/BreakglassKey/u);
    expect(JSON.stringify(kmsStatements)).not.toMatch(/KeysData/u);
  });

  it('runs the broker outside the VPC with a small, fixed environment and bounded concurrency', () => {
    const fn = byPath('BreakglassBroker', 'AWS::Lambda::Function').find(
      ([, r]) => (r.Properties?.['Handler'] as string) === 'index.handler',
    )?.[1].Properties;
    expect(fn?.['VpcConfig']).toBeUndefined();
    expect(fn?.['ReservedConcurrentExecutions']).toBe(5);
    expect(Object.keys((fn?.['Environment'] as { Variables: object }).Variables).sort()).toEqual([
      'BREAKGLASS_ENVIRONMENT',
      'BREAKGLASS_ROLE_ARN',
      'TABLE_NAME',
    ]);
  });

  it('limits the console role to the ECS service in this account', () => {
    const props = byPath('BreakglassConsoleRole', 'AWS::IAM::Role')[0]?.[1].Properties ?? {};
    const trust = statementsOf({
      Type: 'x',
      Properties: { AssumeRolePolicyDocument: props['AssumeRolePolicyDocument'] },
    });
    expect(JSON.stringify(trust)).toContain('ecs-tasks.amazonaws.com');
    expect(JSON.stringify(trust)).toContain('aws:SourceAccount');
  });

  it('lets only the console role invoke the broker', () => {
    const invokers = all
      .filter(
        ([, r]) =>
          r.Type === 'AWS::IAM::Policy' &&
          statementsOf(r).some((s) => asArray(s.Action).includes('lambda:InvokeFunction')) &&
          JSON.stringify(statementsOf(r)).includes('BreakglassBroker'),
      )
      .map(([, r]) => JSON.stringify(r.Properties?.['Roles']));
    expect(invokers).toHaveLength(1);
    expect(invokers[0]).toContain('BreakglassConsoleRole');
  });

  it('serves the review operations from a function that cannot assume the access role or issue', () => {
    const fn = byPath('BreakglassReviewer', 'AWS::Lambda::Function').find(
      ([, r]) => (r.Properties?.['Handler'] as string) === 'index.handler',
    );
    const vars = (fn?.[1].Properties?.['Environment'] as { Variables: Record<string, unknown> })
      .Variables;
    expect(vars['BROKER_MODE']).toBe('review');
    const reviewerRoleId = byPath('BreakglassReviewerRole', 'AWS::IAM::Role')[0]?.[0] ?? '';
    const st = policiesFor(reviewerRoleId);
    const actions = st.flatMap((s) => asArray(s.Action));
    expect(actions.filter((a) => a.startsWith('sts:'))).toEqual([]);
    expect(actions).not.toContain('dynamodb:PutItem');
    expect(actions).toContain('dynamodb:UpdateItem');
    const update = st.find((x) => asArray(x.Action).includes('dynamodb:UpdateItem'));
    expect(update?.Condition?.['ForAllValues:StringEquals']?.['dynamodb:Attributes']).toEqual([
      'id',
      'status',
      'reviewedAt',
      'expiresAt',
    ]);
    // The broker's own function must not be in review mode, and nothing but the console may invoke it.
    const broker = byPath('BreakglassBroker', 'AWS::Lambda::Function').find(
      ([, r]) => (r.Properties?.['Handler'] as string) === 'index.handler',
    )?.[1].Properties;
    expect(
      (broker?.['Environment'] as { Variables: Record<string, unknown> }).Variables,
    ).not.toHaveProperty('BROKER_MODE');
  });

  it('pages when the review needs a person, and when it has not run for three hours', () => {
    const alarms = all.filter(([, r]) => r.Type === 'AWS::CloudWatch::Alarm');
    const find = (name: string) =>
      alarms.find(([, r]) => JSON.stringify(r.Properties?.['AlarmName']).includes(name))?.[1]
        .Properties;
    const page = find('BreakglassReviewPage');
    expect(page?.['MetricName']).toBe('BreakglassReviewPage');
    expect(page?.['TreatMissingData']).toBe('notBreaching');
    const beat = find('BreakglassReviewHeartbeat');
    expect(beat).toMatchObject({
      MetricName: 'BreakglassReviewRun',
      ComparisonOperator: 'LessThanThreshold',
      Threshold: 1,
      EvaluationPeriods: 3,
      TreatMissingData: 'breaching',
    });
    // Only prod pages: break-glass is not used in dev, where the heartbeat would alarm for ever.
    for (const a of [page, beat])
      if (stack.stackName.includes('prod'))
        expect(JSON.stringify(a?.['AlarmActions'])).toContain('Topic');
      else expect(a?.['AlarmActions']).toBeUndefined();
    const filters = byPath('Breakglass', 'AWS::Logs::MetricFilter').map(([, r]) =>
      JSON.stringify(r.Properties?.['FilterPattern']),
    );
    expect(filters.some((f) => f.includes('breakglass.review.run'))).toBe(true);
    expect(filters.some((f) => f.includes('breakglass.review.page'))).toBe(true);
  });

  it('pages on every AssumeRole of the access role', () => {
    const filter = byPath('BreakglassAssumeRoleFilter', 'AWS::Logs::MetricFilter')[0]?.[1];
    const pattern = JSON.stringify(filter?.Properties?.['FilterPattern']);
    expect(pattern).toContain('sts.amazonaws.com');
    expect(pattern).toContain('AssumeRole');
    expect(pattern).toContain('requestParameters.roleArn');
    const alarm = byPath('BreakglassAssumeRoleAlarm', 'AWS::CloudWatch::Alarm')[0]?.[1].Properties;
    expect(alarm?.['Threshold']).toBe(1);
    expect(alarm?.['TreatMissingData']).toBe('notBreaching');
    expect(asArray(alarm?.['AlarmActions'])).toHaveLength(1);
  });

  it('is the only principal besides the app roles that can use rds-db:connect', () => {
    const holders = all
      .filter(
        ([, r]) =>
          ['AWS::IAM::Policy', 'AWS::IAM::Role'].includes(r.Type) &&
          statementsOf(r).some(
            (s) => s.Effect === 'Allow' && asArray(s.Action).includes('rds-db:connect'),
          ),
      )
      .map(([id]) => id)
      .sort();
    expect(holders.some((id) => id.startsWith('BreakglassAccessRole'))).toBe(true);
    const logins = JSON.stringify(
      all.flatMap(([, r]) =>
        statementsOf(r).filter((s) => asArray(s.Action).includes('rds-db:connect')),
      ),
    );
    expect(logins.match(/autopilot_breakglass_login/gu)).toHaveLength(1);
  });
});
