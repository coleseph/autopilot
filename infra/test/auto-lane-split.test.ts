import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { dependencyCycle, digest, flatten } from './flat-template.js';
import { build, GMAIL_CONTEXT, RUNNER_CONTEXT, SERVICES_CONTEXT } from './helpers.js';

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

function diff(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): { added: string[]; removed: string[]; changed: string[] } {
  return {
    added: Object.keys(after).filter((k) => !(k in before)),
    removed: Object.keys(before).filter((k) => !(k in after)),
    changed: Object.keys(after).filter(
      (k) => k in before && JSON.stringify(before[k]) !== JSON.stringify(after[k]),
    ),
  };
}

/** Rules are named after their peers' ids, which differ per stack; compare them by content. */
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

type Split = ReturnType<typeof split>;
// CDK keeps one VPC default-security-group restrictor per stack: the platform copy lost the
// statement for the runner VPC's default group and the lane's copy holds exactly that statement.
const ROOT = 'Custom::VpcRestrictDefaultSGCustomResourceProvider/Role';
const LANE =
  'Autopilot-dev-platform/AutoLane:Custom::VpcRestrictDefaultSGCustomResourceProvider/Role';
const HANDLER = LANE.replace('/Role', '/Handler');
interface Restrictor {
  properties: { Policies: { PolicyDocument: { Statement: unknown[] } }[] };
}
const statements = (r: unknown): unknown[] =>
  (r as Restrictor).properties.Policies.flatMap((p) => p.PolicyDocument.Statement);
const withoutDescription = (r: string): string => r.replace(/"Description":"[^"]*",/u, '');

/**
 * What the platform stack would hold if the lane were not a stack of its own: the fixture. It takes out
 * only what the test below expects the split to add, so any other difference still fails there.
 */
function unsplit(now: Split): Split {
  const { [ROOT]: root, [LANE]: lane, ...security } = now.security;
  const { [HANDLER]: _handler, ...others } = now.others; // eslint-disable-line @typescript-eslint/no-unused-vars
  const joined = structuredClone(root) as Restrictor;
  joined.properties.Policies[0]?.PolicyDocument.Statement.push(...statements(lane));
  const extra = now.rules.find(
    (r) =>
      r.includes('"Description":"Load balancer to target"') &&
      now.rules.some((o) => o !== r && withoutDescription(o) === withoutDescription(r)),
  );
  return {
    security: { ...security, [ROOT]: joined },
    rules: now.rules.filter((r) => r !== extra),
    others,
  };
}

const CONTEXT = { ...RUNNER_CONTEXT, ...SERVICES_CONTEXT, ...GMAIL_CONTEXT };

describe('Auto lane nested stack', { timeout: 120_000 }, () => {
  const flat = (): Map<string, { type: string; properties: unknown }> =>
    flatten(build(CONTEXT).stacks.dev.platform, ['AutoLane']);

  if (process.env.UPDATE_AUTO_LANE_FIXTURE === '1') {
    // Run by `pnpm merge:prep` when main and a branch both changed the fixture (T-861).
    it('writes the fixture', () => {
      mkdirSync(dirname(FIXTURE), { recursive: true });
      writeFileSync(FIXTURE, `${JSON.stringify(unsplit(split(flat())), null, 1)}\n`);
    });
    return;
  }

  it('keeps every IAM, firewall, security group and key resource identical by content', () => {
    const before = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Split;
    const after = split(flat());
    expect([...statements(after.security[ROOT]), ...statements(after.security[LANE])]).toEqual(
      statements(before.security[ROOT]),
    );
    const { [ROOT]: _r, ...beforeRest } = before.security; // eslint-disable-line @typescript-eslint/no-unused-vars
    const { [ROOT]: _a, [LANE]: _l, ...afterRest } = after.security; // eslint-disable-line @typescript-eslint/no-unused-vars
    expect(diff(beforeRest, afterRest)).toEqual({ added: [], removed: [], changed: [] });
    // No rule is removed. The one rule that is new is the services stack attaching the API service to
    // the attempt target group: CDK adds a second egress for the ALB's group to the API group on
    // tcp/8080 (it cannot see the existing one across the nested stack boundary). It is the same
    // direction, peer and port as an existing rule, so it widens nothing.
    expect(before.rules.filter((r) => !after.rules.includes(r))).toEqual([]);
    const added = after.rules.filter((r) => !before.rules.includes(r));
    expect(added).toHaveLength(1);
    expect(added[0]).toContain('"Description":"Load balancer to target"');
    expect(before.rules.map(withoutDescription)).toContain(withoutDescription(added[0] ?? ''));
    // The only other difference: the lane stack's own copy of the VPC default group restrictor's Lambda.
    expect(diff(before.others, after.others)).toEqual({
      added: [HANDLER],
      removed: [],
      changed: [],
    });
  });

  it('has no circular dependency between the platform stack and the lane stack', () => {
    expect(dependencyCycle(build(CONTEXT).stacks.dev.platform)).toBeUndefined();
  });

  it('is built only where the lane is deployed', () => {
    const plain = build(SERVICES_CONTEXT).stacks.dev.platform;
    expect(plain.node.tryFindChild('AutoLane')).toBeUndefined();
    expect(build(CONTEXT).stacks.dev.platform.node.tryFindChild('AutoLane')).toBeDefined();
  });
});
