/**
 * The URL gate takes only exact answers from its switches (review of #814): `auto.kill` must answer
 * exactly `false` to go on, and the send approval exactly `covered: true`. Any other value refuses,
 * as the gate's header promises (fail closed).
 */
import { describe, expect, it, vi } from 'vitest';
import { resolveDeployment } from './deployment.js';
import type { GuardLogger } from './log.js';
import { createSubmitGate, type ApprovalCheck, type AutoKillCheck } from './submit-gate.js';

const PROD = resolveDeployment({ buildTarget: 'prod', env: { AUTOPILOT_ENV: 'prod' } });
type LogFn = GuardLogger['warn'];
const REQ = {
  applicationId: 'app-1',
  traceId: 'trace-1',
  targetUrl: 'https://boards.greenhouse.io/acme/jobs/123',
  challengePresent: false,
};

function gate(autoKilled: AutoKillCheck, approvalCheck: ApprovalCheck) {
  return createSubmitGate({
    deployment: PROD,
    laneRecheck: () => Promise.resolve({ lane: 'auto', policyVersion: 'lp-1' }),
    autoKilled,
    approvalCheck,
    logger: { warn: vi.fn<LogFn>(), info: vi.fn<LogFn>() },
  });
}

const OFF: AutoKillCheck = () => Promise.resolve(false);
const COVERED: ApprovalCheck = () => Promise.resolve({ covered: true });
const NOT_EXACT: unknown[] = [undefined, null, 'yes', 1, 0, ''];

describe('SubmitGate exact switch answers (T-955 AC 1, CO-8)', () => {
  it.each(NOT_EXACT.map((v) => [String(v), v]))(
    'auto.kill answering %s refuses as unreadable',
    async (_name, v) => {
      const out = await gate(() => Promise.resolve(v as boolean), COVERED).check(REQ);
      expect(out).toEqual({
        allowed: false,
        reason: 'kill_switch_unreadable',
        detail: 'auto.kill answer is not a boolean',
      });
    },
  );

  it.each(NOT_EXACT.map((v) => [String(v), v]))(
    'an approval whose covered is %s refuses',
    async (_name, v) => {
      const answer = () => Promise.resolve({ covered: v } as unknown as { covered: true });
      expect(await gate(OFF, answer).check(REQ)).toMatchObject({
        allowed: false,
        reason: 'approval_not_covered',
      });
      const bare = () => Promise.resolve(v as never);
      expect(await gate(OFF, bare).check(REQ)).toMatchObject({ allowed: false });
    },
  );

  it('passes on the approval reason only when it is a string', async () => {
    const answer = (reason: unknown) => () =>
      Promise.resolve({ covered: false, reason } as unknown as { covered: false; reason: string });
    expect(await gate(OFF, answer('org_new')).check(REQ)).toEqual({
      allowed: false,
      reason: 'approval_not_covered',
      detail: 'org_new',
    });
    for (const reason of [undefined, 5, { code: 'x' }])
      expect(await gate(OFF, answer(reason)).check(REQ)).toEqual({
        allowed: false,
        reason: 'approval_not_covered',
        detail: 'approval answer is not covered',
      });
  });

  it('still allows exact answers, and auto.kill true is still kill_switch_on', async () => {
    expect(await gate(OFF, COVERED).check(REQ)).toMatchObject({ allowed: true, mode: 'live' });
    expect(await gate(() => Promise.resolve(true), COVERED).check(REQ)).toMatchObject({
      reason: 'kill_switch_on',
    });
  });
});
