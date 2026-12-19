import { Validations } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { newApp } from '../src/flags.js';
import { TEST_CONTEXT } from './helpers.js';

// Synth with cdk-nag takes several seconds on CI runners.
describe('cdk-nag (AwsSolutions) gate', { timeout: 60_000 }, () => {
  it('synthesizes every stack with no unacknowledged findings', () => {
    const built = buildApp(newApp(), (key) => TEST_CONTEXT[key]);
    expect(() => built.app.synth()).not.toThrow();
  });

  it('synthesizes without account ids (CI policy scan runs with no credentials)', () => {
    const built = buildApp(newApp(), () => undefined);
    expect(() => built.app.synth()).not.toThrow();
  });

  it('fails synth when a new finding appears (the gate is live)', () => {
    const built = buildApp(newApp(), (key) => TEST_CONTEXT[key]);
    const sg = new ec2.SecurityGroup(built.stacks.dev.platform, 'Leaky', {
      vpc: built.stacks.dev.platform.network.vpc,
    });
    sg.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(22));
    expect(() => built.app.synth()).toThrow();
  });

  it('records a reason for every acknowledgement', () => {
    const built = buildApp(newApp(), (key) => TEST_CONTEXT[key]);
    const acks = built.app.node
      .findAll()
      .flatMap((n) =>
        n.node.metadata.filter((m) => m.type === Validations.ACKNOWLEDGED_RULES_METADATA_KEY),
      )
      .flatMap((m) => Object.entries(m.data as Record<string, string>))
      .filter(([id]) => id.startsWith('AwsSolutions::'));
    expect(acks.length).toBeGreaterThan(0);
    for (const [, reason] of acks) expect(reason.length).toBeGreaterThan(30);
  });
});
