import { describe, expect, it, vi } from 'vitest';
import { resolveDeployment, type Deployment } from './deployment.js';
import type { GuardLogger } from './log.js';
import { createSubmitGate, type LaneRecheckResult, type SubmitRequest } from './submit-gate.js';

const PROD: Deployment = resolveDeployment({ buildTarget: 'prod', env: { AUTOPILOT_ENV: 'prod' } });
const NON_PROD: Record<string, Deployment> = {
  dev: resolveDeployment({ buildTarget: 'dev', env: {} }),
  staging: resolveDeployment({ buildTarget: 'prod', env: { AUTOPILOT_ENV: 'staging' } }),
  'dev build claiming prod': resolveDeployment({
    buildTarget: 'dev',
    env: { AUTOPILOT_ENV: 'prod' },
  }),
  'prod build in CI': resolveDeployment({
    buildTarget: 'prod',
    env: { AUTOPILOT_ENV: 'prod', CI: 'true' },
  }),
};

const TARGETS = {
  greenhouse: 'https://boards.greenhouse.io/acme/jobs/123',
  lever: 'https://jobs.lever.co/acme/abc/apply',
  ashby: 'https://jobs.ashbyhq.com/acme/xyz/application',
  workday: 'https://acme.wd5.myworkdayjobs.com/apply',
  greenhouseHttp: 'http://boards.greenhouse.io/acme/jobs/123',
  other: 'https://careers.acme.com/apply',
  fixture: 'http://127.0.0.1:4100/greenhouse/acme/jobs/1',
  garbage: 'not a url',
} as const;

const LANES: LaneRecheckResult['lane'][] = ['auto', 'one_tap', 'manual'];

type LogFn = GuardLogger['warn'];
function silentLogger() {
  return { warn: vi.fn<LogFn>(), info: vi.fn<LogFn>() };
}

function gateFor(
  deployment: Deployment,
  lane: LaneRecheckResult['lane'] | 'throws',
  logger = silentLogger(),
) {
  const laneRecheck = vi.fn(() =>
    lane === 'throws'
      ? Promise.reject(new Error('db down'))
      : Promise.resolve({ lane, policyVersion: 'lp-1' }),
  );
  const autoKilled = vi.fn(() => Promise.resolve(false));
  return {
    gate: createSubmitGate({ deployment, autoKilled, laneRecheck, logger }),
    laneRecheck,
    logger,
  };
}

function req(targetUrl: string, challengePresent = false): SubmitRequest {
  return { applicationId: 'app-1', traceId: 'trace-1', targetUrl, challengePresent };
}

describe('SubmitGate truth table', () => {
  const realTargets = Object.entries(TARGETS).filter(([k]) => k !== 'fixture');

  describe.each(Object.entries(NON_PROD))('non-prod: %s', (_name, deployment) => {
    it.each(
      realTargets.flatMap(([k, url]) =>
        LANES.flatMap((lane) => [false, true].map((c) => [k, url, lane, c] as const)),
      ),
    )(
      'refuses %s (lane=%s, challenge=%s) regardless of inputs',
      async (_k, url, lane, challenge) => {
        const { gate, laneRecheck } = gateFor(deployment, lane);
        const d = await gate.check(req(url, challenge));
        expect(d.allowed).toBe(false);
        if (!d.allowed) expect(['non_prod_environment', 'invalid_target']).toContain(d.reason);
        expect(laneRecheck).not.toHaveBeenCalled();
      },
    );

    it('allows only fixture mode, on loopback, with an auto lane and no challenge', async () => {
      expect(await gateFor(deployment, 'auto').gate.check(req(TARGETS.fixture))).toEqual({
        allowed: true,
        mode: 'fixture',
        policyVersion: 'lp-1',
      });
      expect(await gateFor(deployment, 'one_tap').gate.check(req(TARGETS.fixture))).toMatchObject({
        allowed: false,
        reason: 'lane_not_auto',
      });
      expect(
        await gateFor(deployment, 'auto').gate.check(req(TARGETS.fixture, true)),
      ).toMatchObject({
        allowed: false,
        reason: 'challenge_present',
      });
    });
  });

  describe('prod', () => {
    it.each([TARGETS.greenhouse, TARGETS.lever, TARGETS.ashby])(
      'allows live submit to %s on auto lane',
      async (url) => {
        expect(await gateFor(PROD, 'auto').gate.check(req(url))).toEqual({
          allowed: true,
          mode: 'live',
          policyVersion: 'lp-1',
        });
      },
    );

    it.each([
      [TARGETS.fixture, 'auto', false, 'fixture_target_in_prod'],
      [TARGETS.greenhouseHttp, 'auto', false, 'insecure_target'],
      [TARGETS.workday, 'auto', false, 'ats_not_allowlisted'],
      [TARGETS.other, 'auto', false, 'ats_not_allowlisted'],
      [TARGETS.garbage, 'auto', false, 'invalid_target'],
      [TARGETS.greenhouse, 'auto', true, 'challenge_present'],
      [TARGETS.greenhouse, 'one_tap', false, 'lane_not_auto'],
      [TARGETS.lever, 'manual', false, 'lane_not_auto'],
      [TARGETS.ashby, 'throws', false, 'lane_recheck_failed'],
    ] as const)('refuses %s lane=%s challenge=%s with %s', async (url, lane, challenge, reason) => {
      expect(await gateFor(PROD, lane).gate.check(req(url, challenge))).toMatchObject({
        allowed: false,
        reason,
      });
    });

    it('re-checks the lane policy at submit time on every call', async () => {
      const { gate, laneRecheck } = gateFor(PROD, 'auto');
      await gate.check(req(TARGETS.greenhouse));
      await gate.check(req(TARGETS.greenhouse));
      expect(laneRecheck).toHaveBeenCalledTimes(2);
      expect(laneRecheck).toHaveBeenCalledWith('app-1');
    });
  });

  it('logs every refusal with its trace id and target host', async () => {
    const { gate, logger } = gateFor(NON_PROD['dev'] as Deployment, 'auto');
    await gate.check(req(TARGETS.greenhouse));
    expect(logger.warn).toHaveBeenCalledWith(
      'submit_gate.refused',
      expect.objectContaining({
        traceId: 'trace-1',
        targetHost: 'boards.greenhouse.io',
        reason: 'non_prod_environment',
      }),
    );
  });

  it('defaults to the current process, which under test is never prod', async () => {
    const gate = createSubmitGate({
      autoKilled: () => Promise.resolve(false),
      laneRecheck: () => Promise.resolve({ lane: 'auto', policyVersion: 'lp-1' }),
      logger: silentLogger(),
    });
    expect(await gate.check(req(TARGETS.greenhouse))).toMatchObject({
      allowed: false,
      reason: 'non_prod_environment',
    });
  });

  it('is frozen: no way to swap the deployment or add a bypass', () => {
    const { gate } = gateFor(NON_PROD['dev'] as Deployment, 'auto');
    expect(Object.isFrozen(gate)).toBe(true);
  });
});

describe('SubmitGate auto.kill incident switch (T-510 CO-8)', () => {
  const lane = () => Promise.resolve({ lane: 'auto' as const, policyVersion: 'lp-1' });
  const gateWith = (deployment: Deployment, autoKilled: () => Promise<boolean>) => {
    const laneRecheck = vi.fn(lane);
    const logger = silentLogger();
    return {
      gate: createSubmitGate({ deployment, autoKilled, laneRecheck, logger }),
      laneRecheck,
      logger,
    };
  };

  it.each([
    ['prod live target', PROD, TARGETS.greenhouse],
    ['fixture target', NON_PROD['dev'] as Deployment, TARGETS.fixture],
  ])('refuses a %s while the switch is on, without re-checking the lane', async (_n, d, url) => {
    const { gate, laneRecheck, logger } = gateWith(d, () => Promise.resolve(true));
    expect(await gate.check(req(url))).toMatchObject({ allowed: false, reason: 'auto_killed' });
    expect(laneRecheck).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      'submit_gate.refused',
      expect.objectContaining({ reason: 'auto_killed', traceId: 'trace-1' }),
    );
  });

  it('refuses when the switch cannot be read (fails closed)', async () => {
    const { gate, laneRecheck } = gateWith(PROD, () => Promise.reject(new Error('db down')));
    expect(await gate.check(req(TARGETS.lever))).toMatchObject({
      allowed: false,
      reason: 'kill_switch_unavailable',
    });
    expect(laneRecheck).not.toHaveBeenCalled();
  });

  it('allows again once the switch is off', async () => {
    const { gate } = gateWith(PROD, () => Promise.resolve(false));
    expect(await gate.check(req(TARGETS.ashby))).toMatchObject({ allowed: true, mode: 'live' });
  });

  it('non-prod real targets are still refused before the switch is read', async () => {
    const autoKilled = vi.fn(() => Promise.resolve(false));
    const { gate } = gateWith(NON_PROD['staging'] as Deployment, autoKilled);
    expect(await gate.check(req(TARGETS.greenhouse))).toMatchObject({
      reason: 'non_prod_environment',
    });
    expect(autoKilled).not.toHaveBeenCalled();
  });
});
