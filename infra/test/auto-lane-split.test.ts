import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { digest, flatten } from './flat-template.js';
import { build, GMAIL_CONTEXT, RUNNER_CONTEXT, SERVICES_CONTEXT } from './helpers.js';

/**
 * Before the Auto lane moves into a nested stack: pins today's platform stack (with the lane,
 * services and Gmail) to a fixture captured on main. The next commit moves the lane and changes
 * this test only where the move is expected to differ.
 * Regenerate with UPDATE_AUTO_LANE_FIXTURE=1 on a commit you trust.
 */
const FIXTURE = fileURLToPath(new URL('./fixtures/auto-lane-flat.json', import.meta.url));
const SECURITY_TYPES = [
  'AWS::IAM::Policy',
  'AWS::IAM::ManagedPolicy',
  'AWS::IAM::Role',
  'AWS::NetworkFirewall::RuleGroup',
  'AWS::NetworkFirewall::FirewallPolicy',
  'AWS::NetworkFirewall::Firewall',
  'AWS::EC2::SecurityGroup',
  'AWS::KMS::Key',
];
const RULE_TYPES = ['AWS::EC2::SecurityGroupIngress', 'AWS::EC2::SecurityGroupEgress'];

function split(flat: Map<string, { type: string; properties: unknown }>): {
  security: Record<string, unknown>;
  rules: string[];
  others: Record<string, string>;
} {
  const security: Record<string, unknown> = {};
  const others: Record<string, string> = {};
  const rules: string[] = [];
  for (const [k, r] of [...flat.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (RULE_TYPES.includes(r.type)) rules.push(`${r.type} ${JSON.stringify(r.properties)}`);
    else if (SECURITY_TYPES.includes(r.type)) security[k] = r;
    else others[k] = `${r.type} ${digest(r.properties)}`;
  }
  return { security, rules: rules.sort(), others };
}

describe('platform stack with the Auto lane', { timeout: 120_000 }, () => {
  it('matches the fixture captured on main', () => {
    const context = { ...RUNNER_CONTEXT, ...SERVICES_CONTEXT, ...GMAIL_CONTEXT };
    const now = split(flatten(build(context).stacks.dev.platform, ['AutoLane']));
    const before = JSON.parse(readFileSync(FIXTURE, 'utf8')) as typeof now;
    expect(now).toEqual(before);
  });
});
