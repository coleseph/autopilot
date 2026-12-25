/**
 * T-936 D7 (T-936 §5): the phone's symbols bucket is private, encrypted with the
 * object key, versioned, kept 400 days and written only by a tag-scoped upload role under `symbols/`. No
 * platform role may read it; operators read it through SSO.
 */
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { RETENTION } from '../src/config.js';
import { mobileSymbolsBucketName, mobileSymbolsUploadRoleName } from '../src/names.js';
import { symbolsUploadSubject } from '../src/stacks/ci-stack.js';
import { build, TEST_CONTEXT } from './helpers.js';

const built = build();

type Statement = {
  Sid?: string;
  Effect: string;
  Action: string | string[];
  Resource: unknown;
  Condition?: unknown;
};
const list = <T>(v: T | T[]): T[] => (Array.isArray(v) ? v : [v]);

describe.each(['dev', 'prod'] as const)('%s mobile symbols', { timeout: 60_000 }, (env) => {
  const account = TEST_CONTEXT[`${env}Account`] ?? '';
  const name = mobileSymbolsBucketName(env, account);
  const platform = Template.fromStack(built.stacks[env].platform);

  it('is a private, versioned, KMS bucket kept 400 days', () => {
    const [bucket] = Object.values(
      platform.findResources('AWS::S3::Bucket', { Properties: { BucketName: name } }),
    ) as { Properties: Record<string, unknown> }[];
    expect(bucket).toBeDefined();
    expect(bucket?.Properties).toMatchObject({
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
      VersioningConfiguration: { Status: 'Enabled' },
      OwnershipControls: { Rules: [{ ObjectOwnership: 'BucketOwnerEnforced' }] },
    });
    expect(JSON.stringify(bucket?.Properties['BucketEncryption'])).toContain('aws:kms');
    const rules = (
      bucket?.Properties['LifecycleConfiguration'] as { Rules: Record<string, unknown>[] }
    ).Rules;
    expect(rules.find((r) => r['Id'] === 'expire-symbols')).toMatchObject({
      ExpirationInDays: RETENTION.mobileSymbolsDays,
      Status: 'Enabled',
    });
  });

  it('denies every put, ACL change and delete except by the release role, so no IAM grant can add a writer', () => {
    const policies = Object.values(platform.findResources('AWS::S3::BucketPolicy')).filter((p) =>
      JSON.stringify(p).includes('DenyWritesExceptReleaseRole'),
    ) as { Properties: { PolicyDocument: { Statement: Statement[] } } }[];
    expect(policies).toHaveLength(1);
    const deny = policies[0]?.Properties.PolicyDocument.Statement.find(
      (s) => s.Sid === 'DenyWritesExceptReleaseRole',
    ) as Statement & { Principal: unknown };
    expect(deny).toMatchObject({
      Effect: 'Deny',
      Action: ['s3:DeleteObject*', 's3:PutObject', 's3:PutObjectAcl'],
      Principal: { AWS: '*' },
    });
    expect(deny.Condition).toEqual({
      ArnNotEquals: {
        'aws:PrincipalArn': `arn:aws:iam::${account}:role/${mobileSymbolsUploadRoleName(env)}`,
      },
    });
    expect(JSON.stringify(deny.Resource)).toContain('MobileSymbols');
  });

  it('no platform role is granted anything on it', () => {
    for (const type of ['AWS::IAM::Policy', 'AWS::IAM::ManagedPolicy', 'AWS::IAM::Role'])
      expect(JSON.stringify(platform.findResources(type)), type).not.toContain('MobileSymbols');
  });

  it('only the tag-scoped upload role may put under symbols/, encrypting only through S3', () => {
    const ci = Template.fromStack(built.stacks[env].ci);
    const roles = ci.findResources('AWS::IAM::Role') as Record<
      string,
      { Properties: { RoleName: string; AssumeRolePolicyDocument: { Statement: Statement[] } } }
    >;
    const [uploadId, upload] = Object.entries(roles).find(
      ([, r]) => r.Properties.RoleName === mobileSymbolsUploadRoleName(env),
    ) ?? ['', undefined];
    expect(upload).toBeDefined();
    expect(upload?.Properties.AssumeRolePolicyDocument.Statement[0]?.Condition).toEqual({
      StringEquals: {
        'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
        'token.actions.githubusercontent.com:environment': `mobile-release-${env}`,
      },
      StringLike: {
        'token.actions.githubusercontent.com:sub': symbolsUploadSubject(env),
        'token.actions.githubusercontent.com:job_workflow_ref':
          'coleseph/autopilot/.github/workflows/mobile-release.yml@refs/tags/mobile-v*',
      },
    });
    // The deploy role trusts only its own environment on main, never a release tag.
    const deploy = Object.values(roles).find(
      (r) => r.Properties.RoleName === `autopilot-${env}-github-deploy`,
    );
    expect(JSON.stringify(deploy?.Properties.AssumeRolePolicyDocument)).not.toMatch(
      /mobile|refs\/tags/u,
    );
    expect(symbolsUploadSubject(env)).toMatch(
      /^repo:coleseph\/autopilot:environment:mobile-release-(dev|prod):ref:refs\/tags\/mobile-v\*$/u,
    );
    const policies = Object.values(ci.findResources('AWS::IAM::Policy')) as {
      Properties: { Roles: { Ref: string }[]; PolicyDocument: { Statement: Statement[] } };
    }[];
    const touching = policies.flatMap((p) =>
      p.Properties.PolicyDocument.Statement.filter((s) => JSON.stringify(s).includes(name)).map(
        (s) => ({ s, roles: p.Properties.Roles.map((r) => r.Ref) }),
      ),
    );
    // The deploy role (main-branch deploys) is granted nothing on the bucket.
    for (const t of touching) expect(t.roles).toEqual([uploadId]);
    const statements = policies
      .filter((p) => p.Properties.Roles.some((r) => r.Ref === uploadId))
      .flatMap((p) => p.Properties.PolicyDocument.Statement);
    expect(statements.map((s) => s.Sid).sort()).toEqual([
      'MobileSymbolsEncrypt',
      'MobileSymbolsPut',
    ]);
    const put = statements.find((s) => s.Sid === 'MobileSymbolsPut') as Statement;
    expect(list(put.Action)).toEqual(['s3:PutObject']);
    expect(list(put.Resource)).toEqual([`arn:aws:s3:::${name}/symbols/*`]);
    const enc = statements.find((s) => s.Sid === 'MobileSymbolsEncrypt') as Statement;
    expect(list(enc.Action)).toEqual(['kms:GenerateDataKey']);
    expect(enc.Condition).toEqual({
      StringEquals: {
        'kms:ViaService': 's3.us-east-1.amazonaws.com',
        'kms:EncryptionContext:aws:s3:arn': `arn:aws:s3:::${name}`,
      },
    });
  });
});
