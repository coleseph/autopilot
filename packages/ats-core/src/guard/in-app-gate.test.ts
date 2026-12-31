/**
 * T-969 D2 and AC 5 (gate half): SubmitGate's in-app target. The same truth-table style as
 * submit-gate.test.ts: every required dependency refuses on its own, a throw refuses, and outside
 * prod only a test organisation can receive.
 */
import { describe, expect, it, vi } from 'vitest';
import { resolveDeployment, type Deployment } from './deployment.js';
import type { GuardLogger } from './log.js';
import {
  createInAppGate,
  createInAppPersonGate,
  type InAppGateDeps,
  type InAppPersonGateDeps,
  type InAppSubmitRequest,
} from './in-app-gate.js';

const PROD: Deployment = resolveDeployment({ buildTarget: 'prod', env: { AUTOPILOT_ENV: 'prod' } });
const NON_PROD: Record<string, Deployment> = {
  dev: resolveDeployment({ buildTarget: 'dev', env: {} }),
  staging: resolveDeployment({ buildTarget: 'prod', env: { AUTOPILOT_ENV: 'staging' } }),
  'prod build in CI': resolveDeployment({
    buildTarget: 'prod',
    env: { AUTOPILOT_ENV: 'prod', CI: 'true' },
  }),
};

const REQ: InAppSubmitRequest = {
  applicationId: '0b9b3f8e-2a4c-4d1e-9f6a-1c2d3e4f5a6b',
  orgId: '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f',
  jobId: '2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a',
  traceId: 'trace-1',
};

type LogFn = GuardLogger['warn'];
const silent = () => ({ warn: vi.fn<LogFn>(), info: vi.fn<LogFn>() });

function deps(over: Partial<InAppGateDeps> = {}) {
  return {
    laneRecheck: vi.fn(() => Promise.resolve({ lane: 'auto' as const, policyVersion: 'lane-v2' })),
    autoKilled: vi.fn(() => Promise.resolve(false)),
    approvalCheck: vi.fn(() => Promise.resolve({ covered: true as const })),
    recipient: vi.fn(() => Promise.resolve({ isTest: false, senderIsOwner: false })),
    routeOpen: vi.fn(() => Promise.resolve(true)),
    deployment: PROD,
    logger: silent(),
    ...over,
  };
}

const gate = (d: ReturnType<typeof deps>) => createInAppGate(d);
const reasonOf = async (d: ReturnType<typeof deps>, req: InAppSubmitRequest = REQ) => {
  const out = await gate(d).checkInApp(req);
  return out.allowed ? 'allowed' : out.reason;
};

describe('in-app gate (T-969 AC 5, gate half; D2)', () => {
  it('allows a live delivery in prod to a real organisation when every check passes', async () => {
    const d = deps();
    expect(await gate(d).checkInApp(REQ)).toEqual({
      allowed: true,
      mode: 'live',
      policyVersion: 'lane-v2',
    });
    expect(d.recipient).toHaveBeenCalledWith(REQ.orgId, REQ.applicationId);
    for (const f of [d.routeOpen, d.approvalCheck, d.laneRecheck])
      expect(f).toHaveBeenCalledWith(REQ.applicationId);
  });

  describe.each(Object.entries(NON_PROD))('outside prod: %s (AC 5)', (_name, deployment) => {
    it('refuses a real organisation before reading any switch', async () => {
      const d = deps({ deployment });
      expect(await reasonOf(d)).toBe('org_not_test_outside_prod');
      expect(d.autoKilled).not.toHaveBeenCalled();
      expect(d.approvalCheck).not.toHaveBeenCalled();
    });

    it('allows only a test organisation, in fixture mode', async () => {
      const d = deps({
        deployment,
        recipient: () => Promise.resolve({ isTest: true, senderIsOwner: false }),
      });
      expect(await gate(d).checkInApp(REQ)).toMatchObject({ allowed: true, mode: 'fixture' });
    });
  });

  it('in prod a test organisation receives only from the owner', async () => {
    const test = (senderIsOwner: boolean) =>
      deps({ recipient: () => Promise.resolve({ isTest: true, senderIsOwner }) });
    expect(await reasonOf(test(false))).toBe('test_org_needs_owner');
    expect(await reasonOf(test(true))).toBe('allowed');
  });

  it('a recipient it cannot read refuses, whatever the deployment', async () => {
    for (const deployment of [PROD, NON_PROD.dev as Deployment]) {
      expect(
        await reasonOf(deps({ deployment, recipient: () => Promise.reject(new Error('db down')) })),
      ).toBe('recipient_unreadable');
      for (const bad of [null, {}, { isTest: 'false' }])
        expect(
          await reasonOf(
            deps({
              deployment,
              recipient: () =>
                Promise.resolve(bad as unknown as { isTest: boolean; senderIsOwner: boolean }),
            }),
          ),
        ).toBe('recipient_unreadable');
    }
  });

  const steps: [string, Partial<InAppGateDeps>, string][] = [
    ['auto.kill on', { autoKilled: () => Promise.resolve(true) }, 'kill_switch_on'],
    [
      'auto.kill unreadable',
      { autoKilled: () => Promise.reject(new Error('x')) },
      'kill_switch_unreadable',
    ],
    ['route closed', { routeOpen: () => Promise.resolve(false) }, 'route_closed'],
    [
      'route answers something other than true',
      { routeOpen: () => Promise.resolve('yes' as unknown as boolean) },
      'route_closed',
    ],
    ['route unreadable', { routeOpen: () => Promise.reject(new Error('x')) }, 'route_unreadable'],
    [
      'approval does not cover',
      { approvalCheck: () => Promise.resolve({ covered: false, reason: 'org_new' }) },
      'approval_not_covered',
    ],
    [
      'approval unreadable',
      { approvalCheck: () => Promise.reject(new Error('x')) },
      'approval_unreadable',
    ],
    [
      'lane re-check throws',
      { laneRecheck: () => Promise.reject(new Error('x')) },
      'lane_recheck_failed',
    ],
    [
      'lane is one click',
      { laneRecheck: () => Promise.resolve({ lane: 'one_tap', policyVersion: 'lane-v2' }) },
      'lane_not_auto',
    ],
  ];
  it.each(steps)('refuses when %s', async (_name, over, want) => {
    expect(await reasonOf(deps(over))).toBe(want);
  });

  it('refuses unless auto.kill answers exactly false and the approval exactly covered: true', async () => {
    for (const bad of [undefined, null, 'yes', 1, 0, '']) {
      const killed = await reasonOf(
        deps({ autoKilled: () => Promise.resolve(bad as unknown as boolean) }),
      );
      expect(killed, `autoKilled ${String(bad)}`).toBe('kill_switch_unreadable');
      const approval = () => Promise.resolve({ covered: bad } as unknown as { covered: true });
      expect(await reasonOf(deps({ approvalCheck: approval })), `covered ${String(bad)}`).toBe(
        'approval_not_covered',
      );
      expect(
        await reasonOf(deps({ approvalCheck: () => Promise.resolve(bad as never) })),
        `verdict ${String(bad)}`,
      ).toBe('approval_not_covered');
    }
  });

  it('names what went wrong in each refusal, and says "unknown error" for a throw that is not an Error', async () => {
    const err = (m: string) => () => Promise.reject(new Error(m));
    // Looks like an Error to the type checker, but is not one: its message must not be trusted.
    const notAnError: Error = JSON.parse('{"message":"plain"}') as Error;
    const cases: [Partial<InAppGateDeps>, string, string][] = [
      [{ recipient: err('db down') }, 'recipient_unreadable', 'db down'],
      [{ recipient: () => Promise.reject(notAnError) }, 'recipient_unreadable', 'unknown error'],
      [{ recipient: () => Promise.resolve({} as never) }, 'recipient_unreadable', 'no test flag'],
      [
        { recipient: () => Promise.resolve({ isTest: true, senderIsOwner: false }) },
        'test_org_needs_owner',
        'a test organisation receives only from the owner',
      ],
      [{ autoKilled: () => Promise.resolve(true) }, 'kill_switch_on', 'auto.kill is on'],
      [
        { autoKilled: () => Promise.resolve(null as unknown as boolean) },
        'kill_switch_unreadable',
        'auto.kill answer is not a boolean',
      ],
      [{ autoKilled: err('kv down') }, 'kill_switch_unreadable', 'kv down'],
      [
        { routeOpen: () => Promise.resolve(false) },
        'route_closed',
        'the in-app send route is not open',
      ],
      [{ routeOpen: err('route down') }, 'route_unreadable', 'route down'],
      [
        { approvalCheck: () => Promise.resolve({ covered: false, reason: 'org_new' }) },
        'approval_not_covered',
        'org_new',
      ],
      [
        { approvalCheck: () => Promise.resolve({ covered: false, reason: 7 } as never) },
        'approval_not_covered',
        'approval answer is not covered',
      ],
      [{ approvalCheck: err('approvals down') }, 'approval_unreadable', 'approvals down'],
      [{ laneRecheck: err('lane down') }, 'lane_recheck_failed', 'lane down'],
      [
        { laneRecheck: () => Promise.resolve({ lane: 'one_tap', policyVersion: 'lane-v2' }) },
        'lane_not_auto',
        'lane is one_tap (lane-v2)',
      ],
    ];
    for (const [over, reason, detail] of cases)
      expect(await gate(deps(over)).checkInApp(REQ), detail).toEqual({
        allowed: false,
        reason,
        detail,
      });
    const staging = { ...(NON_PROD['staging'] as Deployment), reasons: ['one', 'two'] };
    expect(await gate(deps({ deployment: staging })).checkInApp(REQ)).toEqual({
      allowed: false,
      reason: 'org_not_test_outside_prod',
      detail: 'not prod (one; two)',
    });
    expect(await gate(deps()).checkInApp({ ...REQ, orgId: 'x' })).toEqual({
      allowed: false,
      reason: 'invalid_target',
      detail: 'in-app request does not parse',
    });
  });

  it('runs the checks in order: kill, route, approval, lane', async () => {
    const order: string[] = [];
    const d = deps({
      autoKilled: () => (order.push('kill'), Promise.resolve(false)),
      routeOpen: () => (order.push('route'), Promise.resolve(true)),
      approvalCheck: () => (order.push('approval'), Promise.resolve({ covered: true })),
      laneRecheck: () => (
        order.push('lane'),
        Promise.resolve({ lane: 'auto', policyVersion: 'v' })
      ),
    });
    await gate(d).checkInApp(REQ);
    expect(order).toEqual(['kill', 'route', 'approval', 'lane']);
    const killed = deps({ autoKilled: () => Promise.resolve(true) });
    await gate(killed).checkInApp(REQ);
    expect(killed.routeOpen).not.toHaveBeenCalled();
    expect(killed.approvalCheck).not.toHaveBeenCalled();
  });

  it('refuses a request that does not parse, without asking anything', async () => {
    const d = deps();
    for (const bad of [
      { ...REQ, orgId: 'org-1' },
      { ...REQ, traceId: '' },
      { ...REQ, targetUrl: 'https://boards.greenhouse.io/x' },
    ] as unknown[])
      expect(await reasonOf(d, bad as InAppSubmitRequest)).toBe('invalid_target');
    expect(d.recipient).not.toHaveBeenCalled();
  });

  it('logs every decision with its trace id, target and organisation', async () => {
    const logger = silent();
    await gate(deps({ routeOpen: () => Promise.resolve(false), logger })).checkInApp(REQ);
    expect(logger.warn).toHaveBeenCalledWith(
      'submit_gate.refused',
      expect.objectContaining({
        traceId: 'trace-1',
        target: 'in_app',
        orgId: REQ.orgId,
        reason: 'route_closed',
      }),
    );
    const okLogger = silent();
    await gate(deps({ logger: okLogger })).checkInApp(REQ);
    expect(okLogger.info).toHaveBeenCalledWith(
      'submit_gate.allowed',
      expect.objectContaining({ applicationId: REQ.applicationId, env: 'prod' }),
    );
  });

  it('defaults to the current process, which under test is never prod', async () => {
    const d: Partial<ReturnType<typeof deps>> = deps();
    delete d.deployment;
    expect(await createInAppGate(d as InAppGateDeps).checkInApp(REQ)).toMatchObject({
      allowed: false,
      reason: 'org_not_test_outside_prod',
    });
  });

  it('is frozen: no way to swap a dependency or add a bypass', () => {
    const d = deps();
    const g = gate(d);
    expect(Object.isFrozen(g)).toBe(true);
    expect(Object.keys(g)).toEqual(['checkInApp']);
    d.routeOpen = vi.fn(() => Promise.resolve(false));
    return expect(g.checkInApp(REQ)).resolves.toMatchObject({ allowed: true });
  });
});

describe('in-app gate for a send the person presses (T-969 D5)', () => {
  const personDeps = (over: Partial<InAppPersonGateDeps> = {}) => ({
    recipient: vi.fn(() => Promise.resolve({ isTest: false, senderIsOwner: false })),
    personApproved: vi.fn(() => Promise.resolve(true)),
    deployment: PROD,
    logger: silent(),
    ...over,
  });
  const check = (d: InAppPersonGateDeps, req: InAppSubmitRequest = REQ) =>
    createInAppPersonGate(d).checkInApp(req);

  it('allows a live delivery in prod when the person approved exactly this application', async () => {
    const d = personDeps();
    expect(await check(d)).toEqual({ allowed: true, mode: 'live', policyVersion: 'person' });
    expect(d.personApproved).toHaveBeenCalledWith(REQ.applicationId);
    expect(d.recipient).toHaveBeenCalledWith(REQ.orgId, REQ.applicationId);
  });

  it.each(Object.entries(NON_PROD))(
    'keeps the deployment rule in %s: a real organisation never receives',
    async (_name, deployment) => {
      const d = personDeps({ deployment });
      expect(await check(d)).toMatchObject({ reason: 'org_not_test_outside_prod' });
      expect(d.personApproved).not.toHaveBeenCalled();
      const test = () => Promise.resolve({ isTest: true, senderIsOwner: false });
      expect(await check(personDeps({ deployment, recipient: test }))).toMatchObject({
        allowed: true,
        mode: 'fixture',
      });
    },
  );

  it('in prod a test organisation receives only from the owner', async () => {
    const who = (senderIsOwner: boolean) => () => Promise.resolve({ isTest: true, senderIsOwner });
    expect(await check(personDeps({ recipient: who(false) }))).toMatchObject({
      reason: 'test_org_needs_owner',
    });
    expect(await check(personDeps({ recipient: who(true) }))).toMatchObject({ allowed: true });
  });

  it('refuses unless the approval answers exactly true, and when it cannot be read', async () => {
    for (const answer of [false, undefined, null, 1, 'true', { covered: true }])
      expect(
        await check(personDeps({ personApproved: () => Promise.resolve(answer as boolean) })),
      ).toEqual({
        allowed: false,
        reason: 'approval_not_covered',
        detail: 'the person has not approved what would be sent',
      });
    expect(
      await check(personDeps({ personApproved: () => Promise.reject(new Error('db down')) })),
    ).toEqual({ allowed: false, reason: 'approval_unreadable', detail: 'db down' });
  });

  it('refuses a request that does not parse, and a recipient it cannot read', async () => {
    const d = personDeps();
    expect(await check(d, { ...REQ, orgId: 'x' })).toMatchObject({ reason: 'invalid_target' });
    expect(d.recipient).not.toHaveBeenCalled();
    expect(
      await check(personDeps({ recipient: () => Promise.reject(new Error('gone')) })),
    ).toMatchObject({ reason: 'recipient_unreadable' });
  });

  it('logs who pressed: a person here, the worker in the automatic gate', async () => {
    const mine = silent();
    await check(personDeps({ logger: mine }));
    expect(mine.info).toHaveBeenCalledWith(
      'submit_gate.allowed',
      expect.objectContaining({ traceId: 'trace-1', target: 'in_app', by: 'person' }),
    );
    const theirs = silent();
    await gate(deps({ logger: theirs })).checkInApp(REQ);
    expect(theirs.info).toHaveBeenCalledWith(
      'submit_gate.allowed',
      expect.objectContaining({ by: 'worker' }),
    );
  });
});
