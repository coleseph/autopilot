/**
 * T-954: the gate takes the page's check class. A passive page is let through only when the
 * system's switch (T-959) says yes; until then every check refuses exactly as before.
 */
import { describe, expect, it } from 'vitest';
import type { ChallengeClass } from '../dom/challenges.js';
import type { Deployment } from './deployment.js';
import {
  createSubmitGate,
  hiringSystemOf,
  passiveCheckAllowed,
  PASSIVE_CHECKS_CLOSED,
  type HiringSystem,
  type PassiveCheckSwitch,
  type SubmitDecision,
  type SubmitRequest,
} from './submit-gate.js';

const PROD: Deployment = { env: 'prod', isProd: true, reasons: [] };
const DEV: Deployment = { env: 'dev', isProd: false, reasons: ['test'] };
const LIVE = 'https://boards.greenhouse.io/acme/jobs/1';
const FIXTURE = 'http://127.0.0.1:4100/greenhouse/fixtureco/jobs/1';

type Switch = 'default' | 'open' | 'closed' | 'throws' | 'truthy';
const SWITCHES: Record<Exclude<Switch, 'default'>, PassiveCheckSwitch> = {
  open: () => Promise.resolve(true),
  closed: () => Promise.resolve(false),
  throws: () => Promise.reject(new Error('switch store down')),
  // Anything but a real `true` is closed.
  truthy: () => Promise.resolve('yes' as unknown as boolean),
};

function gate(deployment: Deployment, sw: Switch, killed = false) {
  const logs: { event: string; fields: Readonly<Record<string, unknown>> }[] = [];
  const g = createSubmitGate({
    deployment,
    autoKilled: () => Promise.resolve(killed),
    approvalCheck: () => Promise.resolve({ covered: true }),
    laneRecheck: () => Promise.resolve({ lane: 'auto', policyVersion: 'p1' }),
    ...(sw === 'default' ? {} : { passiveChecksOpen: SWITCHES[sw] }),
    logger: {
      info: (event, fields) => logs.push({ event, fields }),
      warn: (event, fields) => logs.push({ event, fields }),
    },
  });
  return { g, logs };
}

function req(targetUrl: string, present: boolean, cls?: ChallengeClass): SubmitRequest {
  return {
    applicationId: 'app-1',
    traceId: 'trace-1',
    targetUrl,
    challengePresent: present,
    ...(cls === undefined ? {} : { challengeClass: cls }),
  };
}

const REFUSED = {
  allowed: false,
  reason: 'challenge_present',
  detail: 'a challenge is on the page',
};
const allowed = (mode: 'live' | 'fixture'): SubmitDecision => ({
  allowed: true,
  mode,
  policyVersion: 'p1',
});

describe('SubmitGate passive checks (T-954 truth table)', () => {
  // [deployment, target, challengePresent, class, switch, expected]
  const ROWS: [string, Deployment, string, boolean, ChallengeClass | undefined, Switch, unknown][] =
    [];
  for (const [d, url, mode] of [
    [PROD, LIVE, 'live'],
    [DEV, FIXTURE, 'fixture'],
  ] as const) {
    const at = d.env;
    for (const sw of ['default', 'open', 'closed', 'throws', 'truthy'] as const) {
      ROWS.push([`${at} no check, switch ${sw}`, d, url, false, undefined, sw, allowed(mode)]);
      ROWS.push([`${at} unclassified check, switch ${sw}`, d, url, true, undefined, sw, REFUSED]);
      ROWS.push([`${at} interactive, switch ${sw}`, d, url, true, 'interactive', sw, REFUSED]);
      ROWS.push([
        `${at} interactive without the flag, switch ${sw}`,
        d,
        url,
        false,
        'interactive',
        sw,
        REFUSED,
      ]);
      const passive = sw === 'open' ? allowed(mode) : REFUSED;
      ROWS.push([`${at} passive, switch ${sw}`, d, url, true, 'passive', sw, passive]);
      ROWS.push([
        `${at} passive without the flag, switch ${sw}`,
        d,
        url,
        false,
        'passive',
        sw,
        passive,
      ]);
    }
  }

  it.each(ROWS)('%s', async (_n, d, url, present, cls, sw, expected) => {
    const { g } = gate(d, sw);
    expect(await g.check(req(url, present, cls))).toEqual(expected);
  });

  it('target rules come first: an open switch never opens a real host outside prod or off the allowlist', async () => {
    const { g: dev } = gate(DEV, 'open');
    expect(await dev.check(req(LIVE, true, 'passive'))).toMatchObject({
      reason: 'non_prod_environment',
    });
    const { g: prod } = gate(PROD, 'open');
    expect(await prod.check(req('https://jobs.example.com/apply', true, 'passive'))).toMatchObject({
      reason: 'ats_not_allowlisted',
    });
    expect(await prod.check(req(FIXTURE, true, 'passive'))).toMatchObject({
      reason: 'fixture_target_in_prod',
    });
  });

  it('the kill switch and the lane re-check still apply after an open switch', async () => {
    const { g } = gate(PROD, 'open', true);
    expect(await g.check(req(LIVE, true, 'passive'))).toMatchObject({ reason: 'kill_switch_on' });
  });

  it('the switch is asked per hiring system and application, and only for passive pages', async () => {
    const asked: [HiringSystem, string][] = [];
    const g = createSubmitGate({
      deployment: PROD,
      autoKilled: () => Promise.resolve(false),
      approvalCheck: () => Promise.resolve({ covered: true }),
      laneRecheck: () => Promise.resolve({ lane: 'auto', policyVersion: 'p1' }),
      passiveChecksOpen: (system, applicationId) => {
        asked.push([system, applicationId]);
        return Promise.resolve(false);
      },
      logger: { info: () => undefined, warn: () => undefined },
    });
    await g.check(req(LIVE, false));
    await g.check(req(LIVE, true, 'interactive'));
    expect(asked).toEqual([]);
    await g.check(req('https://jobs.lever.co/acme/1', true, 'passive'));
    await g.check(req('https://jobs.ashbyhq.com/acme/1', true, 'passive'));
    await g.check(req(LIVE, true, 'passive'));
    expect(asked).toEqual([
      ['lever', 'app-1'],
      ['ashby', 'app-1'],
      ['greenhouse', 'app-1'],
    ]);
  });

  it('hiringSystemOf maps only allowlisted and fixture hosts', () => {
    expect(hiringSystemOf(LIVE)).toBe('greenhouse');
    expect(hiringSystemOf(FIXTURE)).toBe('fixture');
    expect(hiringSystemOf('https://greenhouse.io.evil.example/x')).toBeNull();
    expect(hiringSystemOf('not a url')).toBeNull();
  });
});

describe('T-954 AC 2: with the switch off a page with any check is refused exactly as today', () => {
  it.each([
    ['prod', PROD, LIVE],
    ['dev fixture', DEV, FIXTURE],
  ] as const)('%s', async (_n, d, url) => {
    const old = gate(d, 'default');
    const before = await old.g.check(req(url, true));
    for (const cls of ['passive', 'interactive'] as const) {
      for (const sw of ['default', 'closed', 'throws'] as const) {
        const now = gate(d, sw);
        expect(await now.g.check(req(url, true, cls))).toEqual(before);
        const { challengeClass, ...rest } = now.logs[0]?.fields ?? {};
        expect(challengeClass).toBe(cls);
        expect(now.logs[0]?.event).toBe(old.logs[0]?.event);
        expect(rest).toEqual(old.logs[0]?.fields);
        // A caller that does not classify logs no class at all, not even an empty one.
        expect(Object.keys(old.logs[0]?.fields ?? {})).not.toContain('challengeClass');
      }
    }
  });
});

describe('passiveCheckAllowed (T-954)', () => {
  const asked: string[] = [];
  const recording =
    (answer: () => Promise<boolean>): PassiveCheckSwitch =>
    (system) => {
      asked.push(system);
      return answer();
    };

  it('is false without asking the switch when the target is no known system', async () => {
    asked.length = 0;
    const open = recording(() => Promise.resolve(true));
    for (const url of ['https://jobs.example.com/apply', 'not a url'])
      expect(await passiveCheckAllowed(open, req(url, true, 'passive'))).toBe(false);
    expect(asked).toEqual([]);
  });

  it('is exactly false when the switch throws or answers anything but true', async () => {
    for (const sw of [
      recording(() => Promise.reject(new Error('down'))),
      recording(() => Promise.resolve(false)),
      recording(() => Promise.resolve(1 as unknown as boolean)),
    ])
      expect(await passiveCheckAllowed(sw, req(LIVE, true, 'passive'))).toBe(false);
  });

  it('the default switch answers exactly false for every system', async () => {
    for (const system of ['greenhouse', 'lever', 'ashby', 'fixture'] as const)
      expect(await PASSIVE_CHECKS_CLOSED(system, 'app-1')).toBe(false);
  });

  it('is true only when a known system answers true', async () => {
    expect(
      await passiveCheckAllowed(
        recording(() => Promise.resolve(true)),
        req(LIVE, true, 'passive'),
      ),
    ).toBe(true);
  });
});
