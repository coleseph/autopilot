/**
 * T-936 D7 (T-936 AC 5, symbols half): the phone's symbols bucket is private, encrypted with the
 * object key, versioned, kept 400 days and written only by the deploy role under `symbols/`. No
 * platform role may read it; operators read it through SSO.
 */
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { RETENTION } from '../src/config.js';
import { mobileSymbolsBucketName } from '../src/names.js';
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

  it('no platform role is granted anything on it', () => {
    for (const type of ['AWS::IAM::Policy', 'AWS::IAM::ManagedPolicy', 'AWS::IAM::Role'])
      expect(JSON.stringify(platform.findResources(type)), type).not.toContain('MobileSymbols');
  });

  it('the deploy role may only put under symbols/, and encrypt only through S3 for that bucket', () => {
    const statements = (
      Object.values(Template.fromStack(built.stacks[env].ci).findResources('AWS::IAM::Policy')) as {
        Properties: { PolicyDocument: { Statement: Statement[] } };
      }[]
    ).flatMap((p) => p.Properties.PolicyDocument.Statement);
    const touching = statements.filter((s) => JSON.stringify(s).includes(name));
    expect(touching.map((s) => s.Sid).sort()).toEqual(['MobileSymbolsEncrypt', 'MobileSymbolsPut']);
    const put = touching.find((s) => s.Sid === 'MobileSymbolsPut') as Statement;
    expect(list(put.Action)).toEqual(['s3:PutObject']);
    expect(list(put.Resource)).toEqual([`arn:aws:s3:::${name}/symbols/*`]);
    const enc = touching.find((s) => s.Sid === 'MobileSymbolsEncrypt') as Statement;
    expect(list(enc.Action)).toEqual(['kms:GenerateDataKey']);
    expect(enc.Condition).toEqual({
      StringEquals: {
        'kms:ViaService': 's3.us-east-1.amazonaws.com',
        'kms:EncryptionContext:aws:s3:arn': `arn:aws:s3:::${name}`,
      },
    });
    for (const s of statements)
      for (const a of list(s.Action)) expect(a, a).not.toMatch(/^s3:(Get|List|Delete)/);
  });
});
