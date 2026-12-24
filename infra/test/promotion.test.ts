/** T-702 part 4c-2: images move dev -> staging -> prod by digest, read-only, into each account's own registry. */
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { build, SERVICES_CONTEXT } from './helpers.js';

const CONTEXT: Record<string, string> = {
  ...SERVICES_CONTEXT,
  stagingAccount: '333333333333',
  stagingCertificateArn:
    'arn:aws:acm:us-east-1:333333333333:certificate/44444444-4444-4444-4444-444444444444',
  stagingDomain: 'staging.example.test',
  stagingAdminCertificateArn:
    'arn:aws:acm:us-east-1:333333333333:certificate/55555555-5555-5555-5555-555555555555',
  stagingWorkosClientId: 'client_stg',
  stagingWorkosStaffOrgId: 'org_stg',
  stagingStaffEmailDomain: 'example.test',
};

interface PolicyStatement {
  Sid?: string;
  Effect: string;
  Action: string | string[];
  Resource?: unknown;
  Principal?: unknown;
  Condition?: Record<string, unknown>;
}

function repoStatements(t: Template): PolicyStatement[] {
  return Object.values(t.findResources('AWS::ECR::Repository')).flatMap(
    (r) =>
      (r as { Properties: { RepositoryPolicyText?: { Statement: PolicyStatement[] } } }).Properties
        .RepositoryPolicyText?.Statement ?? [],
  );
}

describe('image promotion', { timeout: 60_000 }, () => {
  const built = build(CONTEXT);
  const staging = built.staging;
  if (staging === undefined) throw new Error('no staging');

  it('dev lets only the staging deploy role pull, and only to read', () => {
    const statements = repoStatements(Template.fromStack(built.stacks.dev.platform));
    expect(statements).toHaveLength(6); // one per repository
    for (const s of statements) {
      expect(s.Sid).toBe('PromotionPull');
      const json = JSON.stringify(s);
      expect(json).toContain('333333333333');
      expect(json).toContain('role/autopilot-staging-github-deploy');
      expect(json).not.toMatch(/PutImage|UploadLayerPart|InitiateLayerUpload|ecr:\*/u);
    }
  });

  it('staging lets only the prod deploy role pull', () => {
    const json = JSON.stringify(repoStatements(Template.fromStack(staging.platform)));
    expect(json).toContain('role/autopilot-prod-github-deploy');
    expect(json).not.toContain('autopilot-staging-github-deploy');
  });

  it('prod, the last environment, opens its registry to nobody', () => {
    expect(repoStatements(Template.fromStack(built.stacks.prod.platform))).toHaveLength(0);
  });

  it('without a staging account dev and prod open nothing', () => {
    const plain = build(
      Object.fromEntries(Object.entries(CONTEXT).filter(([k]) => k !== 'stagingAccount')),
    );
    expect(repoStatements(Template.fromStack(plain.stacks.dev.platform))).toHaveLength(0);
  });

  it('each deploy role may read only the previous account registry, in addition to its own', () => {
    const stmts = (stack: Parameters<typeof Template.fromStack>[0]): PolicyStatement[] =>
      Object.values(Template.fromStack(stack).findResources('AWS::IAM::Policy')).flatMap(
        (r) =>
          (r as { Properties: { PolicyDocument: { Statement: PolicyStatement[] } } }).Properties
            .PolicyDocument.Statement,
      );
    const pull = (stack: Parameters<typeof Template.fromStack>[0]): PolicyStatement | undefined =>
      stmts(stack).find((s) => s.Sid === 'PromotionPullFromPrevious');
    expect(pull(built.stacks.dev.ci)).toBeUndefined();
    const fromDev = JSON.stringify(pull(staging.ci));
    expect(fromDev).toContain('111111111111:repository/autopilot/api');
    expect(fromDev).not.toMatch(/Put|Upload|Initiate/u);
    expect(JSON.stringify(pull(built.stacks.prod.ci))).toContain(
      '333333333333:repository/autopilot/clamav',
    );
  });

  it('the registry key lets the next deploy role decrypt only through ECR, and the role may use it', () => {
    const keyStatements = (stack: Parameters<typeof Template.fromStack>[0]): PolicyStatement[] =>
      Object.values(Template.fromStack(stack).findResources('AWS::KMS::Key')).flatMap(
        (r) =>
          (r as { Properties: { KeyPolicy: { Statement: PolicyStatement[] } } }).Properties
            .KeyPolicy.Statement,
      );
    const grant = keyStatements(built.stacks.dev.platform).filter(
      (s) => s.Sid === 'PromotionDecryptViaEcr',
    );
    expect(grant).toHaveLength(1);
    const json = JSON.stringify(grant[0]);
    expect(json).toContain('role/autopilot-staging-github-deploy');
    expect(json).toContain('ecr.us-east-1.amazonaws.com');
    expect(grant[0]?.Action).toEqual(['kms:Decrypt', 'kms:DescribeKey']);
    // Prod has no next environment; nothing is added to its keys.
    expect(
      keyStatements(built.stacks.prod.platform).some((s) => s.Sid === 'PromotionDecryptViaEcr'),
    ).toBe(false);
    const identity = Object.values(Template.fromStack(staging.ci).findResources('AWS::IAM::Policy'))
      .flatMap(
        (r) =>
          (r as { Properties: { PolicyDocument: { Statement: PolicyStatement[] } } }).Properties
            .PolicyDocument.Statement,
      )
      .find((s) => s.Sid === 'PromotionDecryptViaEcr');
    expect(JSON.stringify(identity)).toContain('111111111111:key/*');
    expect(JSON.stringify(identity)).toContain('ecr.us-east-1.amazonaws.com');
  });
});
