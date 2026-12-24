/**
 * ASVS V12.3.3: TLS on the workers to clamd link, through ECS Service Connect TLS
 * (docs/design/V12.3.3.md). Whether TLS works for a TCP port with no appProtocol is proven only by the
 * first staging deploy (docs/security/register/launch_gate.py, V12.3.3 checklist line).
 */
import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { build, SERVICES_CONTEXT } from './helpers.js';

const built = build(SERVICES_CONTEXT);
const servicesStack = built.stacks.dev.services;
if (servicesStack === undefined) throw new Error('services stack not built');
const services = Template.fromStack(servicesStack);
const platformStack = built.stacks.dev.platform;
const platform = Template.fromStack(platformStack);
// The CA, role, key and alarm live in a nested stack (the platform stack is near its resource limit).
const tls = Template.fromStack(platformStack.serviceConnectTlsStack);

type Json = Record<string, unknown>;
const all = (t: Template, type: string): Json[] =>
  Object.values(t.findResources(type)).map((r) => (r as { Properties: Json }).Properties);
const named = (t: Template, type: string, logicalPrefix: string): Json => {
  const hit = Object.entries(t.findResources(type)).find(([id]) => id.startsWith(logicalPrefix));
  if (hit === undefined) throw new Error(`no ${type} ${logicalPrefix}`);
  return (hit[1] as { Properties: Json }).Properties;
};
const statements = (doc: unknown): Json[] => (doc as { Statement: Json[] }).Statement;
const idOf = (t: Template, type: string, prefix: string): string => {
  const id = Object.keys(t.findResources(type)).find((k) => k.startsWith(prefix));
  if (id === undefined) throw new Error(`no ${type} ${prefix}`);
  return id;
};

describe('Service Connect TLS (V12.3.3)', { timeout: 60_000 }, () => {
  it('puts the exact tls block on the scanner entry and on no other service', () => {
    const entries = all(services, 'AWS::ECS::Service').flatMap((s) => {
      const sc = s.ServiceConnectConfiguration as { Services?: Json[] } | undefined;
      return (sc?.Services ?? []).map((e) => e);
    });
    const withTls = entries.filter((e) => e.Tls !== undefined);
    expect(withTls).toHaveLength(1);
    const entry = withTls[0] as { ClientAliases: { DnsName: string }[]; Tls: Json };
    expect(entry.ClientAliases[0]?.DnsName).toBe('scanner.autopilot.internal');
    const tls = entry.Tls as {
      IssuerCertificateAuthority: { AwsPcaAuthorityArn: unknown };
      KmsKey: unknown;
      RoleArn: unknown;
    };
    // The values are imports of the platform stack's CA, key and role, nothing literal.
    const text = JSON.stringify(tls);
    expect(Object.keys(tls).sort()).toEqual(['IssuerCertificateAuthority', 'KmsKey', 'RoleArn']);
    expect(JSON.stringify(tls.IssuerCertificateAuthority)).toContain('ServiceConnectTlsAuthority');
    expect(JSON.stringify(tls.KmsKey)).toContain('ServiceConnectTlsKey');
    expect(JSON.stringify(tls.RoleArn)).toContain('ServiceConnectTlsInfrastructureRole');
    expect(text).not.toMatch(/arn:aws:acm-pca:[a-z0-9-]+:\d{12}/u);
  });

  it('the CA is a short-lived root, tagged for ECS, with an activated certificate', () => {
    const ca = named(tls, 'AWS::ACMPCA::CertificateAuthority', 'ServiceConnectTlsAuthority');
    expect(ca).toMatchObject({
      Type: 'ROOT',
      UsageMode: 'SHORT_LIVED_CERTIFICATE',
      KeyAlgorithm: 'EC_prime256v1',
      SigningAlgorithm: 'SHA256WITHECDSA',
    });
    expect(ca.Tags).toEqual(expect.arrayContaining([{ Key: 'AmazonECSManaged', Value: 'true' }]));
    tls.resourceCountIs('AWS::ACMPCA::CertificateAuthorityActivation', 1);
    expect(
      named(tls, 'AWS::ACMPCA::CertificateAuthorityActivation', 'ServiceConnectTls'),
    ).toMatchObject({
      Status: 'ACTIVE',
    });
  });

  it('the infrastructure role is assumable only by ECS in this account and issues only from our CA', () => {
    const role = named(tls, 'AWS::IAM::Role', 'ServiceConnectTlsInfrastructureRole');
    const trust = statements(role.AssumeRolePolicyDocument);
    expect(trust).toHaveLength(1);
    expect(trust[0]).toMatchObject({
      Effect: 'Allow',
      Action: 'sts:AssumeRole',
      Principal: { Service: 'ecs.amazonaws.com' },
      Condition: { StringEquals: { 'aws:SourceAccount': expect.stringMatching(/./u) as unknown } },
    });
    expect(role.ManagedPolicyArns).toBeUndefined();
    const policy = named(
      tls,
      'AWS::IAM::Policy',
      'ServiceConnectTlsInfrastructureRoleDefaultPolicy',
    );
    const stmts = statements(policy.PolicyDocument);
    const caArn = JSON.stringify({
      'Fn::GetAtt': [
        idOf(tls, 'AWS::ACMPCA::CertificateAuthority', 'ServiceConnectTlsAuthority'),
        'Arn',
      ],
    });
    for (const s of stmts) {
      const actions = ([] as string[]).concat(s.Action as string | string[]);
      if (actions.some((a) => a.startsWith('acm-pca:'))) {
        expect(JSON.stringify(s.Resource)).toBe(caArn);
        expect(s.Effect).toBe('Allow');
      } else {
        expect(JSON.stringify(s.Resource)).toContain('secret:ecs-sc!*');
      }
      for (const a of actions) expect(a).not.toContain('*');
    }
    const issue = stmts.find((s) => JSON.stringify(s.Action).includes('IssueCertificate'));
    expect(issue?.Condition).toEqual({
      StringEquals: { 'acm-pca:TemplateArn': 'arn:aws:acm-pca:::template/EndEntityCertificate/V1' },
    });
  });

  it('only the infrastructure role may use the KMS key', () => {
    const key = named(tls, 'AWS::KMS::Key', 'ServiceConnectTlsKey');
    expect(key.EnableKeyRotation).toBe(true);
    const stmts = statements((key as { KeyPolicy: unknown }).KeyPolicy);
    const allow = stmts.find((s) => s.Sid === 'AllowServiceConnectTlsRole');
    expect(allow?.Effect).toBe('Allow');
    expect([...(allow?.Action as string[])].sort()).toEqual(
      [
        'kms:Encrypt',
        'kms:Decrypt',
        'kms:GenerateDataKey',
        'kms:GenerateDataKeyPair',
        'kms:DescribeKey',
      ].sort(),
    );
    const deny = stmts.find((s) => s.Sid === 'DenyUseExceptServiceConnectTlsRole');
    expect(deny).toMatchObject({ Effect: 'Deny', Principal: { AWS: '*' } });
    expect(JSON.stringify(deny?.Condition)).toContain('aws:PrincipalArn');
    // AWS service principals are not denied, so ECS and KMS grants can still rotate the secrets.
    expect(deny?.Condition).toMatchObject({
      BoolIfExists: { 'aws:PrincipalIsAWSService': 'false' },
    });
    expect(JSON.stringify(deny?.Condition)).toContain('ServiceConnectTlsInfrastructureRole');
    expect(deny?.Action).toEqual(expect.arrayContaining(['kms:Decrypt', 'kms:GenerateDataKey']));
  });

  it('denies reading the TLS key secrets to every task, execution and human role', () => {
    const denied = new Set<string>();
    for (const p of all(platform, 'AWS::IAM::ManagedPolicy')) {
      const hit = statements(p.PolicyDocument).find(
        (s) =>
          s.Effect === 'Deny' &&
          s.Action === 'secretsmanager:GetSecretValue' &&
          JSON.stringify(s.Resource).includes('secret:ecs-sc!*'),
      );
      if (hit) for (const r of p.Roles as { Ref: string }[]) denied.add(r.Ref);
    }
    const roles = Object.keys(platform.findResources('AWS::IAM::Role'));
    const prefixes = (
      [
        'ComputeApiTaskRole',
        'ComputeWorkersTaskRole',
        'ComputePrivacyWorkersTaskRole',
        'ComputeWebTaskRole',
        'ComputeAdminTaskRole',
        'ComputeScannerTaskRole',
        'ComputeApiExecutionRole',
        'ComputeWorkersExecutionRole',
        'ComputePrivacyWorkersExecutionRole',
        'ComputeWebExecutionRole',
        'ComputeAdminExecutionRole',
        'ComputeScannerExecutionRole',
        'ComputeMigrateTaskRole',
        'ComputeMigrateExecutionRole',
        'BreakglassAccessRole',
        'BreakglassConsoleRole',
        'BreakglassBrokerRole',
        'BreakglassReviewerRole',
        'StorageAuditVerifierRole',
        'StorageRestoreOperatorRole',
        'BastionInstanceRole',
      ] as const
    ).map((p) => roles.find((r) => r.startsWith(p)));
    for (const [i, id] of prefixes.entries()) expect(id, `role #${i}`).toBeDefined();
    for (const id of prefixes) expect(denied.has(id as string), id).toBe(true);
    // Everything else is an AWS service role (flow logs, trail, monitoring, log retention, a custom
    // resource), the resume sandbox, or the infrastructure role itself, which is the one reader.
    const rest = roles.filter((r) => !denied.has(r)).map((r) => r.replace(/[0-9A-F]{8}$/u, ''));
    expect(rest.sort()).toEqual(
      [
        'CustomVpcRestrictDefaultSGCustomResourceProviderRole',
        'DatabasePostgresMonitoringRole',
        'LogRetentionaae0aa3c5b4d4f87b02d85b201efdd8aServiceRole',
        'NetworkVpcFlowLogIAMRole',
        'AuditTrailLogsRole',
        'ResumeSandboxRole',
      ].sort(),
    );
  });

  it('pages when a certificate rotation fails', () => {
    const filter = named(tls, 'AWS::Logs::MetricFilter', 'ServiceConnectTlsRotationFailedFilter');
    expect(filter.FilterPattern).toContain('secretsmanager.amazonaws.com');
    expect(filter.FilterPattern).toContain('RotationFailed');
    tls.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'autopilot-dev-ServiceConnectTlsRotationFailed',
      Threshold: 1,
      TreatMissingData: 'notBreaching',
      AlarmActions: [{ Ref: Match.stringLikeRegexp('AlarmTopic') }],
    });
  });

  it('keeps clamd on the workers-only security group rule', () => {
    const ingress = all(platform, 'AWS::EC2::SecurityGroupIngress').filter(
      (i) => i.ToPort === 3310,
    );
    expect(ingress).toHaveLength(1);
  });
});
