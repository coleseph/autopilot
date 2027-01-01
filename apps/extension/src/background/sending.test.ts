import { ApiError, type SendApprovalView } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { ExtensionOutdatedError, type AuthedApi } from './api.js';
import { createSendingController } from './sending.js';
import { NotPairedError } from './tokens.js';

type Approval = NonNullable<SendApprovalView['approval']>;
const approval = (over: Partial<Approval> = {}): Approval => ({
  status: 'active',
  textVersion: 2,
  scope: {
    profileIds: ['0190a0b0-0000-7000-8000-00000000b001'],
    dailyLimit: 5,
    minFit: 50,
    excludedCompanyIds: ['0190a0b0-0000-7000-8000-00000000c001'],
    answerGroups: ['contact'],
  },
  grantedAt: '2026-12-25T10:00:00.000Z',
  changedAt: '2026-12-25T10:00:00.000Z',
  withdrawnAt: null,
  ...over,
});

function setup(handler: (id: string, args: unknown) => unknown, busy = false) {
  const calls: { id: string; args: unknown }[] = [];
  const api: AuthedApi = {
    call: ((contract: { id: string }, args: unknown) => {
      calls.push({ id: contract.id, args });
      try {
        return Promise.resolve(handler(contract.id, args));
      } catch (err) {
        return Promise.reject(err instanceof Error ? err : new Error('x'));
      }
    }) as unknown as AuthedApi['call'],
  };
  return { controller: createSendingController({ api, busy: () => busy }), calls };
}
const view = (a: Approval | null, version = 2): SendApprovalView =>
  ({ version, text: {}, approval: a, ask: a === null }) as unknown as SendApprovalView;
const apiError = (status: number, code: string) =>
  new ApiError(status, { error: { code, message: 'x', traceId: 't', details: [] } } as never);

describe('side panel send approval line and stop (T-955 part 3)', () => {
  it('says on, paused or off, and never hands the panel the scope', async () => {
    for (const [a, v, want] of [
      [approval(), 2, 'on'],
      [approval({ textVersion: 1 }), 2, 'paused'],
      [approval({ status: 'withdrawn' }), 2, 'off'],
      [null, 2, 'off'],
    ] as const) {
      const { controller } = setup(() => view(a, v));
      const reply = await controller.status();
      expect(reply).toEqual({ sending: want });
      expect(JSON.stringify(reply)).not.toContain('profileIds');
    }
  });

  it('says while this browser is sending one (T-957)', async () => {
    const { controller } = setup(() => view(approval()), true);
    expect(await controller.status()).toEqual({ sending: 'on', now: true });
    // Also after the person stopped it: a form in the tab may still be sent.
    const stopped = setup(() => view(approval({ status: 'withdrawn' })), true);
    expect(await stopped.controller.status()).toEqual({ sending: 'off', now: true });
  });

  it('reads with the status route only, and stops with the withdraw route and no step-up', async () => {
    const { controller, calls } = setup((id) =>
      id === 'sendApproval.get' ? view(approval()) : { withdrawnAt: 'x', alreadySending: 2 },
    );
    await controller.status();
    expect(await controller.stop()).toEqual({ stopped: true, alreadySending: 2 });
    expect(calls.map((c) => c.id)).toEqual(['sendApproval.get', 'sendApproval.withdraw']);
    // The extension has no way to turn sending on: it only ever calls these two routes.
    expect(
      calls.every((c) => c.id === 'sendApproval.get' || c.id === 'sendApproval.withdraw'),
    ).toBe(true);
    // The stop names no client: the audit must not say "web" for a request the web did not send.
    expect(calls[1]?.args).toEqual({ query: {} });
  });

  it('maps failures to fixed codes: not paired, outdated, failed, and nothing active', async () => {
    const fail = (err: Error) =>
      setup(() => {
        throw err;
      }).controller;
    expect(await fail(new NotPairedError()).status()).toEqual({ error: 'not_paired' });
    expect(await fail(new ExtensionOutdatedError()).status()).toEqual({ error: 'outdated' });
    expect(await fail(new Error('boom')).status()).toEqual({ error: 'failed' });
    expect(await fail(new NotPairedError()).stop()).toEqual({
      stopped: false,
      error: 'not_paired',
    });
    expect(await fail(new ExtensionOutdatedError()).stop()).toEqual({
      stopped: false,
      error: 'outdated',
    });
    expect(await fail(apiError(404, 'not_found')).stop()).toEqual({
      stopped: false,
      error: 'nothing_active',
    });
    expect(await fail(apiError(500, 'internal')).stop()).toEqual({
      stopped: false,
      error: 'failed',
    });
  });
});
