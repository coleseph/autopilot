import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { allStacks, build } from './helpers.js';

/**
 * Synth snapshots: any change to a template shows up in review as a snapshot
 * diff. Update deliberately with `pnpm --filter @autopilot/infra test -u`.
 */
describe('synth snapshots', { timeout: 60_000 }, () => {
  const stacks = allStacks(build());
  it.each(stacks.map((s) => [s.stackName, s] as const))('%s', (_name, stack) => {
    expect(Template.fromStack(stack).toJSON()).toMatchSnapshot();
  });
});
