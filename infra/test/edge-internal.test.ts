/**
 * T-409 part 3b-1: the Auto runner's attempt API (`/v1/internal/*`) is never served by the public
 * load balancer. The block is a listener rule at the highest priority, so no later service rule
 * can route those paths from the internet.
 */
import { describe, expect, it } from 'vitest';
import { asArray, build, resources } from './helpers.js';

const platforms = Object.values(build().stacks).map((s) => s.platform);

type Rule = {
  Priority: number;
  Conditions: { Field: string; PathPatternConfig?: { Values: string[] } }[];
  Actions: { Type: string; FixedResponseConfig?: { StatusCode: string } }[];
};

describe.each(
  platforms
    .map((p) => [p.stackName, p] as const)
    .filter(([, p]) =>
      resources(p).some(([, r]) => r.Type === 'AWS::ElasticLoadBalancingV2::Listener'),
    ),
)('%s edge', (_n, stack) => {
  const rules = resources(stack).filter(
    ([, r]) => r.Type === 'AWS::ElasticLoadBalancingV2::ListenerRule',
  );

  // Stacks without a certificate have no HTTPS listener at all, so nothing is served there.
  it('answers 404 for /v1/internal/* before any other rule', () => {
    const rule = rules
      .map(([, r]) => r.Properties as unknown as Rule)
      .find((r) =>
        r.Conditions.some((c) => c.PathPatternConfig?.Values.includes('/v1/internal/*')),
      );
    expect(rule?.Priority).toBe(1);
    expect(asArray(rule?.Actions)[0]).toMatchObject({
      Type: 'fixed-response',
      FixedResponseConfig: { StatusCode: '404' },
    });
    const priorities = rules.map(([, r]) => (r.Properties as unknown as Rule).Priority);
    expect(Math.min(...priorities)).toBe(1);
  });
});
