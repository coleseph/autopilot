import { describe, expect, it, vi } from 'vitest';
import { resolveDeployment, type Deployment } from './deployment.js';
import type { GuardLogger } from './log.js';
import {
  createSubmitGate,
  type ApprovalCheck,
  type LaneRecheckResult,
  type SubmitRequest,
} from './submit-gate.js';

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
  return {
    gate: createSubmitGate({
      approvalCheck: () => Promise.resolve({ covered: true }),
      deployment,
      laneRecheck,
      autoKilled: () => Promise.resolve(false),
      logger,
    }),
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
        // T-754 D2: a person-sends system is refused by name before the environment is looked at.
        if (!d.allowed)
          expect(['non_prod_environment', 'invalid_target', 'person_sends_system']).toContain(
            d.reason,
          );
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
      // T-754 D2: a system where the person sends is refused by name, before the allowlist.
      [TARGETS.workday, 'auto', false, 'person_sends_system'],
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

  describe('send approval (T-955 AC 1)', () => {
    const approvalGate = (approvalCheck: () => Promise<{ covered: boolean; reason?: string }>) => {
      const laneRecheck = vi.fn(() =>
        Promise.resolve({ lane: 'auto' as const, policyVersion: 'lp-1' }),
      );
      return {
        laneRecheck,
        gate: createSubmitGate({
          deployment: PROD,
          laneRecheck,
          autoKilled: () => Promise.resolve(false),
          approvalCheck: approvalCheck as never,
          logger: silentLogger(),
        }),
      };
    };

    it.each(['no_approval', 'withdrawn', 'outdated_text', 'daily_limit_reached'])(
      'refuses with approval_not_covered when the check says %s, and never reaches the lane re-check',
      async (reason) => {
        const { gate, laneRecheck } = approvalGate(() =>
          Promise.resolve({ covered: false, reason }),
        );
        expect(await gate.check(req(TARGETS.greenhouse))).toEqual({
          allowed: false,
          reason: 'approval_not_covered',
          detail: reason,
        });
        expect(laneRecheck).not.toHaveBeenCalled();
      },
    );

    it('treats a throw as not covered (approval_unreadable)', async () => {
      const { gate, laneRecheck } = approvalGate(() => Promise.reject(new Error('db down')));
      expect(await gate.check(req(TARGETS.greenhouse))).toMatchObject({
        allowed: false,
        reason: 'approval_unreadable',
      });
      expect(laneRecheck).not.toHaveBeenCalled();
    });

    it('names what went wrong for an error, and says "unknown error" for anything else', async () => {
      const named = approvalGate(() => Promise.reject(new Error('db down')));
      expect(await named.gate.check(req(TARGETS.greenhouse))).toMatchObject({
        reason: 'approval_unreadable',
        detail: 'db down',
      });
      // A non-Error rejection is the case under test.
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      const odd = approvalGate(() => Promise.reject('boom'));
      expect(await odd.gate.check(req(TARGETS.greenhouse))).toMatchObject({
        reason: 'approval_unreadable',
        detail: 'unknown error',
      });
    });

    it('runs after auto.kill: a killed Auto never asks the approval', async () => {
      const approvalCheck = vi.fn<ApprovalCheck>(() => Promise.resolve({ covered: true }));
      const gate = createSubmitGate({
        deployment: PROD,
        laneRecheck: () => Promise.resolve({ lane: 'auto', policyVersion: 'lp-1' }),
        autoKilled: () => Promise.resolve(true),
        approvalCheck,
        logger: silentLogger(),
      });
      expect(await gate.check(req(TARGETS.greenhouse))).toMatchObject({ reason: 'kill_switch_on' });
      expect(approvalCheck).not.toHaveBeenCalled();
    });

    it('allows when covered and the lane is auto', async () => {
      const { gate } = approvalGate(() => Promise.resolve({ covered: true }));
      expect(await gate.check(req(TARGETS.greenhouse))).toMatchObject({ allowed: true });
    });
  });

  describe('auto.kill (T-409, CO-8)', () => {
    const killGate = (autoKilled: () => Promise<boolean>) => {
      const laneRecheck = vi.fn(() =>
        Promise.resolve({ lane: 'auto' as const, policyVersion: 'lp-1' }),
      );
      return {
        laneRecheck,
        gate: createSubmitGate({
          approvalCheck: () => Promise.resolve({ covered: true }),
          deployment: PROD,
          laneRecheck,
          autoKilled,
          logger: silentLogger(),
        }),
      };
    };

    it('refuses when the switch is on, before the lane re-check', async () => {
      const { gate, laneRecheck } = killGate(() => Promise.resolve(true));
      expect(await gate.check(req(TARGETS.greenhouse))).toMatchObject({
        allowed: false,
        reason: 'kill_switch_on',
      });
      expect(laneRecheck).not.toHaveBeenCalled();
    });

    it('fails closed when the switch cannot be read', async () => {
      const { gate, laneRecheck } = killGate(() => Promise.reject(new Error('db down')));
      expect(await gate.check(req(TARGETS.greenhouse))).toMatchObject({
        allowed: false,
        reason: 'kill_switch_unreadable',
      });
      expect(laneRecheck).not.toHaveBeenCalled();
    });

    it('allows when the switch is off and everything else passes', async () => {
      const { gate } = killGate(() => Promise.resolve(false));
      expect(await gate.check(req(TARGETS.greenhouse))).toMatchObject({ allowed: true });
    });

    it('still refuses a non-prod target first', async () => {
      const gate = createSubmitGate({
        approvalCheck: () => Promise.resolve({ covered: true }),
        deployment: Object.values(NON_PROD)[0] as Deployment,
        laneRecheck: () => Promise.resolve({ lane: 'auto', policyVersion: 'lp-1' }),
        autoKilled: () => Promise.resolve(true),
        logger: silentLogger(),
      });
      expect(await gate.check(req(TARGETS.greenhouse))).toMatchObject({
        reason: 'non_prod_environment',
      });
    });
  });

  it('defaults to the current process, which under test is never prod', async () => {
    const gate = createSubmitGate({
      approvalCheck: () => Promise.resolve({ covered: true }),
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
