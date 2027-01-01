/**
 * T-759, the network part (ADR-0042): the runner network is sized for the first year before the
 * first production deploy, because a later change of range replaces the whole network. The
 * address blocks of three zones are laid out from the start and one zone is built, so going to
 * three leaves the first zone's subnets where they are.
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- CloudFormation JSON is untyped */
import {
  AUTO_MAX_CONCURRENT_ATTEMPTS_PER_VENDOR,
  AUTO_VENDORS,
} from '@autopilot/contracts/auto-egress';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import {
  RUNNER_ATTEMPTS_PER_USER_AT_ONCE,
  RUNNER_NETWORK,
  RUNNER_NETWORK_CIDR,
  runnerUsersServed,
  VENDOR_SUBNET_MASK,
} from '../src/constructs/runner-network.js';
import { allResources, build, RUNNER_CONTEXT, type CfnResource } from './helpers.js';

const PROD_RUNNER = { ...RUNNER_CONTEXT, prodAutoRunnerApiUrl: 'https://api.internal.example' };
const props = (r: CfnResource): Record<string, any> => (r.Properties ?? {}) as never;
/** Every runner subnet of prod as `logical id -> [zone, block]`. */
const subnetsOf = (context: Record<string, string>): Record<string, [string, string]> =>
  Object.fromEntries(
    allResources(build(context).stacks.prod.platform)
      .filter(([id, r]) => r.Type === 'AWS::EC2::Subnet' && id.startsWith('RunnerNetwork'))
      .map(([id, r]) => [id, [props(r).AvailabilityZone, props(r).CidrBlock]]),
  );

const one = subnetsOf(PROD_RUNNER);
const three = subnetsOf({ ...PROD_RUNNER, prodAutoRunnerZones: '3' });

describe('the runner network’s range (T-759)', () => {
  it('T-759 AC 5: the range, the cap and the zones are written down with the users they serve', () => {
    expect(RUNNER_NETWORK).toEqual({
      mask: 19,
      zonesLaidOut: 3,
      zonesBuilt: 1,
      vendorSubnetMask: 24,
      // What one zone's subnet of one hiring system can hold; the cap in use stays below it.
      attemptsAtOncePerVendor: 240,
    });
    expect(VENDOR_SUBNET_MASK).toBe(24);
    // AWS keeps 5 addresses of a subnet; the rest must hold the ceiling with some to spare for
    // tasks that are stopping.
    expect(2 ** (32 - VENDOR_SUBNET_MASK) - 5).toBeGreaterThanOrEqual(
      RUNNER_NETWORK.attemptsAtOncePerVendor + 10,
    );
    expect(AUTO_MAX_CONCURRENT_ATTEMPTS_PER_VENDOR).toBeLessThanOrEqual(
      RUNNER_NETWORK.attemptsAtOncePerVendor,
    );
    // The count of users: an estimate, 40 people for each attempt that can run at once.
    expect(RUNNER_ATTEMPTS_PER_USER_AT_ONCE).toBe(1 / 40);
    expect(runnerUsersServed(AUTO_MAX_CONCURRENT_ATTEMPTS_PER_VENDOR)).toBe(1_000);
    expect(runnerUsersServed(RUNNER_NETWORK.attemptsAtOncePerVendor)).toBe(9_600);
    // Each environment has a range of its own, and none overlaps another or a main network.
    expect(RUNNER_NETWORK_CIDR).toEqual({
      dev: '10.30.0.0/19',
      prod: '10.31.0.0/19',
      staging: '10.32.0.0/19',
    });
    for (const name of ['dev', 'staging', 'prod'] as const) {
      expect(loadConfig(name, () => undefined).vpcCidr.startsWith('10.3')).toBe(false);
    }
  });

  it('builds one zone by default, in every environment', () => {
    for (const name of ['dev', 'staging', 'prod'] as const)
      expect(loadConfig(name, () => undefined).autoRunnerZones).toBe(1);
    expect(new Set(Object.values(one).map(([zone]) => zone))).toEqual(new Set(['us-east-1a']));
    // Three hiring systems and the three service groups, one subnet each.
    expect(Object.keys(one)).toHaveLength(AUTO_VENDORS.length + 3);
    const nat = (context: Record<string, string>) =>
      allResources(build(context).stacks.prod.platform).filter(
        ([id, r]) => r.Type === 'AWS::EC2::NatGateway' && id.startsWith('RunnerNetwork'),
      );
    expect(nat(PROD_RUNNER)).toHaveLength(1);
    expect(nat({ ...PROD_RUNNER, prodAutoRunnerZones: '3' })).toHaveLength(3);
  });

  it('T-759 AC 6: going from one zone to three leaves the first zone’s subnets unchanged', () => {
    expect(Object.keys(three)).toHaveLength((AUTO_VENDORS.length + 3) * 3);
    for (const [id, subnet] of Object.entries(one)) expect(three[id], id).toEqual(subnet);
    // No two blocks are the same, and every block is inside the range.
    const blocks = Object.values(three).map(([, block]) => block);
    expect(new Set(blocks).size).toBe(blocks.length);
    for (const block of blocks) expect(block).toMatch(/^10\.31\.(?:[0-9]|[12][0-9]|3[01])\./u);
  });

  it('the layout is pinned: a change that moves a block shows here', () => {
    const table = Object.fromEntries(
      Object.entries(three).map(([id, [zone, block]]) => [
        id.replace(/^RunnerNetworkVpc/u, '').replace(/[0-9A-F]{8}$/u, ''),
        `${zone} ${block}`,
      ]),
    );
    expect(table).toMatchInlineSnapshot(`
      {
        "endpointsSubnet1Subnet": "us-east-1a 10.31.0.0/28",
        "endpointsSubnet2Subnet": "us-east-1b 10.31.0.16/28",
        "endpointsSubnet3Subnet": "us-east-1c 10.31.0.32/28",
        "firewallSubnet1Subnet": "us-east-1a 10.31.0.96/28",
        "firewallSubnet2Subnet": "us-east-1b 10.31.0.112/28",
        "firewallSubnet3Subnet": "us-east-1c 10.31.0.128/28",
        "publicSubnet1Subnet": "us-east-1a 10.31.0.48/28",
        "publicSubnet2Subnet": "us-east-1b 10.31.0.64/28",
        "publicSubnet3Subnet": "us-east-1c 10.31.0.80/28",
        "runnerashbySubnet1Subnet": "us-east-1a 10.31.7.0/24",
        "runnerashbySubnet2Subnet": "us-east-1b 10.31.8.0/24",
        "runnerashbySubnet3Subnet": "us-east-1c 10.31.9.0/24",
        "runnergreenhouseSubnet1Subnet": "us-east-1a 10.31.1.0/24",
        "runnergreenhouseSubnet2Subnet": "us-east-1b 10.31.2.0/24",
        "runnergreenhouseSubnet3Subnet": "us-east-1c 10.31.3.0/24",
        "runnerleverSubnet1Subnet": "us-east-1a 10.31.4.0/24",
        "runnerleverSubnet2Subnet": "us-east-1b 10.31.5.0/24",
        "runnerleverSubnet3Subnet": "us-east-1c 10.31.6.0/24",
      }
    `);
  });

  it('refuses a zone count the environment cannot hold', () => {
    expect(() =>
      loadConfig('prod', (k) => (k === 'prodAutoRunnerZones' ? '4' : undefined)),
    ).toThrow(/AutoRunnerZones/u);
    expect(() => loadConfig('dev', (k) => (k === 'devAutoRunnerZones' ? '3' : undefined))).toThrow(
      /AutoRunnerZones/u,
    );
    expect(() =>
      loadConfig('prod', (k) => (k === 'prodAutoRunnerZones' ? 'two' : undefined)),
    ).toThrow(/AutoRunnerZones/u);
  });
});
