import { NestedStack, type Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { buildApp, type BuiltApp } from '../src/app.js';
import { newApp } from '../src/flags.js';

const digest = (c: string): string => `sha256:${c.repeat(64)}`;
/** Fake image digests, as a deploy passes them (`-c images=<json>`). */
export const TEST_IMAGES = {
  api: digest('a'),
  workers: digest('b'),
  web: digest('c'),
  employer: digest('7'),
  admin: digest('d'),
  clamav: digest('e'),
  runner: digest('f'),
};

export const TEST_CONTEXT: Record<string, string> = {
  images: JSON.stringify(TEST_IMAGES),
  devAccount: '111111111111',
  prodAccount: '222222222222',
  devCertificateArn:
    'arn:aws:acm:us-east-1:111111111111:certificate/00000000-0000-0000-0000-000000000000',
};

/** Gmail settings for both environments (CO-18: the gmail workers' resources exist only with them). */
export const GMAIL_CONTEXT: Record<string, string> = Object.fromEntries(
  (['dev', 'prod'] as const).flatMap((env) => [
    [`${env}GmailClientId`, 'client-123456.apps.googleusercontent.com'],
    [`${env}GmailPushServiceAccount`, 'push@autopilot-gmail.iam.gserviceaccount.com'],
    [`${env}GmailPushTopic`, 'projects/autopilot-gmail/topics/gmail-changes'],
    [`${env}GmailPushSubscription`, 'projects/autopilot-gmail/subscriptions/gmail-push'],
  ]),
);

export function build(context: Record<string, string> = TEST_CONTEXT): BuiltApp {
  // These suites test the Gmail resources themselves, so they stand in for the approval (gmail-off.test.ts
  // runs the real guard).
  return buildApp(
    newApp(),
    (key) => context[key],
    () => true,
  );
}

export function allStacks(built: BuiltApp): Stack[] {
  return [
    ...Object.values(built.stacks),
    ...(built.staging === undefined ? [] : [built.staging]),
  ].flatMap((s) => [
    s.platform,
    s.ci,
    ...(s.services ? [s.services] : []),
    ...(s.mail ? [s.mail] : []),
    ...(s.jobMail ? [s.jobMail] : []),
  ]);
}

export type CfnResource = { Type: string; Properties?: Record<string, unknown> };

export function resources(stack: Stack): [string, CfnResource][] {
  const json = Template.fromStack(stack).toJSON() as { Resources: Record<string, CfnResource> };
  return Object.entries(json.Resources);
}

export function asArray<T>(v: T | T[] | undefined): T[] {
  if (v === undefined) return [];
  return Array.isArray(v) ? v : [v];
}

/** Context that deploys the Auto runner stack in dev (runner VPC, firewalls, attempt API). */
export const RUNNER_CONTEXT: Record<string, string> = {
  ...TEST_CONTEXT,
  devAutoRunnerApiUrl: 'https://api.internal.example',
  devAutoRunnerApiCertificateArn:
    'arn:aws:acm:us-east-1:111111111111:certificate/11111111-1111-1111-1111-111111111111',
  prodAutoRunnerApiCertificateArn:
    'arn:aws:acm:us-east-1:222222222222:certificate/22222222-2222-2222-2222-222222222222',
};

/** Context that deploys the services stack in dev (domain, both certificates, WorkOS values). */
export const SERVICES_CONTEXT: Record<string, string> = {
  ...TEST_CONTEXT,
  devDomain: 'dev.example.test',
  devAdminCertificateArn:
    'arn:aws:acm:us-east-1:111111111111:certificate/33333333-3333-3333-3333-333333333333',
  devWorkosClientId: 'client_test',
  devWorkosStaffOrgId: 'org_test',
  devStaffEmailDomain: 'example.test',
};

/** The nested stacks under a stack (resources CloudFormation counts separately). */
export function nestedStacks(stack: Stack): NestedStack[] {
  return stack.node.findAll().filter((n): n is NestedStack => n instanceof NestedStack);
}

/** Every resource of a stack and of its nested stacks, for assertions that do not care where it lives. */
export function allResources(stack: Stack): [string, CfnResource][] {
  return [stack, ...nestedStacks(stack)].flatMap((s) => resources(s));
}
