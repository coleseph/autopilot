import type { Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { buildApp, type BuiltApp } from '../src/app.js';
import { newApp } from '../src/flags.js';

export const TEST_CONTEXT: Record<string, string> = {
  devAccount: '111111111111',
  prodAccount: '222222222222',
  devCertificateArn:
    'arn:aws:acm:us-east-1:111111111111:certificate/00000000-0000-0000-0000-000000000000',
};

export function build(context: Record<string, string> = TEST_CONTEXT): BuiltApp {
  return buildApp(newApp(), (key) => context[key]);
}

export function allStacks(built: BuiltApp): Stack[] {
  return Object.values(built.stacks).flatMap((s) => [s.platform, s.ci]);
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
