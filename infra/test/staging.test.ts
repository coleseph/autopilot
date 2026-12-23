/**
 * T-702 part 4c: the staging environment (design section 9) and the one-account-per-environment guard.
 */
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { deployEnv } from '../src/constructs/service-env.js';
import { allStacks, build, SERVICES_CONTEXT, TEST_CONTEXT } from './helpers.js';

const STAGING: Record<string, string> = {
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

describe('staging environment', { timeout: 60_000 }, () => {
  it('is built only when its account is given', () => {
    expect(build(TEST_CONTEXT).staging).toBeUndefined();
    expect(build(STAGING).staging).toBeDefined();
  });

  const staging = build(STAGING).staging;
  if (staging === undefined) throw new Error('no staging');

  it('has its own stacks, deploy role and OIDC subject', () => {
    expect(staging.platform.stackName).toBe('Autopilot-staging-platform');
    expect(staging.services?.stackName).toBe('Autopilot-staging-services');
    const ci = JSON.stringify(Template.fromStack(staging.ci).toJSON());
    expect(ci).toContain('autopilot-staging-github-deploy');
    expect(ci).toContain('environment:staging:ref:refs/heads/main');
    expect(ci).not.toContain('environment:dev:');
    expect(ci).not.toContain('environment:prod:');
  });

  it('runs as prod does for data: multi-AZ, retained, protected, and never ENV=prod', () => {
    const cfg = loadConfig('staging', (k) => STAGING[k]);
    expect(cfg.db.multiAz).toBe(true);
    expect(cfg.db.deletionProtection).toBe(true);
    expect(cfg.retainData).toBe(true);
    expect(deployEnv(cfg)).toBe('staging');
    expect(staging.platform.terminationProtection).toBe(true);
  });

  it('runs two api and two web tasks and does not autoscale', () => {
    const t = Template.fromStack(staging.services as NonNullable<typeof staging.services>);
    const counts = Object.values(t.findResources('AWS::ECS::Service')).map(
      (r) => (r as { Properties: { ServiceName: string; DesiredCount: number } }).Properties,
    );
    for (const name of ['api', 'web'])
      expect(counts.find((c) => c.ServiceName === `autopilot-staging-${name}`)?.DesiredCount).toBe(
        2,
      );
    expect(
      Object.keys(t.findResources('AWS::ApplicationAutoScaling::ScalableTarget')),
    ).toHaveLength(0);
  });

  it('uses address space that overlaps neither dev nor prod', () => {
    const cidr = (n: 'dev' | 'staging' | 'prod'): string =>
      loadConfig(n, (k) => STAGING[k]).vpcCidr;
    expect(new Set([cidr('dev'), cidr('staging'), cidr('prod')]).size).toBe(3);
  });

  it('stays under the stack size warning', () => {
    for (const s of allStacks(build(STAGING))) {
      const n = Object.keys(
        (Template.fromStack(s).toJSON() as { Resources: Record<string, unknown> }).Resources,
      ).length;
      expect(n, s.stackName).toBeLessThanOrEqual(450);
    }
  });
});

describe('one account per environment', () => {
  it.each([
    ['dev', 'prod', { devAccount: '1', prodAccount: '1' }],
    ['dev', 'staging', { devAccount: '1', prodAccount: '2', stagingAccount: '1' }],
    ['staging', 'prod', { devAccount: '1', prodAccount: '2', stagingAccount: '2' }],
  ])('refuses %s and %s in one account', (_a, _b, accounts) => {
    expect(() => build({ ...TEST_CONTEXT, ...accounts })).toThrow(/same AWS account/);
  });

  it('accepts three different accounts and ignores an unset one', () => {
    expect(() => build({ ...TEST_CONTEXT, stagingAccount: '333333333333' })).not.toThrow();
    expect(() => build({ images: TEST_CONTEXT['images'] ?? '' })).not.toThrow();
  });

  it('needs every environment to name its account once staging or prod has one', () => {
    const without = (key: string): Record<string, string> =>
      Object.fromEntries(Object.entries(TEST_CONTEXT).filter(([k]) => k !== key));
    const noDev = without('devAccount');
    expect(() => build({ ...noDev, stagingAccount: '333333333333' })).toThrow(/dev must also/);
    const noProd = without('prodAccount');
    expect(() => build({ ...noProd, devAccount: '111111111111' })).not.toThrow();
    expect(() => build({ ...noProd, prodAccount: '' })).not.toThrow();
  });
});

describe('Gmail settings', () => {
  const ctx = {
    ...TEST_CONTEXT,
    devGmailClientId: 'client-123456.apps.googleusercontent.com',
    devGmailPushServiceAccount: 'push@autopilot-gmail.iam.gserviceaccount.com',
    devGmailPushTopic: 'projects/autopilot-gmail/topics/gmail-changes',
    devGmailPushSubscription: 'projects/autopilot-gmail/subscriptions/gmail-push',
  };
  it('are off unless all four are given, and a partial or malformed set fails synth', () => {
    expect(loadConfig('dev', (k) => TEST_CONTEXT[k]).services.gmail).toBeUndefined();
    expect(loadConfig('dev', (k) => ctx[k as keyof typeof ctx]).services.gmail?.pushTopic).toBe(
      'projects/autopilot-gmail/topics/gmail-changes',
    );
    const partial = { ...ctx, devGmailPushTopic: '' };
    expect(() => loadConfig('dev', (k) => partial[k as keyof typeof partial])).toThrow(/together/);
    const bad = { ...ctx, devGmailPushTopic: 'gmail-changes' };
    expect(() => loadConfig('dev', (k) => bad[k as keyof typeof bad])).toThrow(/projects/);
  });
});
