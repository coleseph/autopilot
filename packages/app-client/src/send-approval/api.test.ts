import { describe, expect, it } from 'vitest';
import {
  grantSendApproval,
  loadSendApproval,
  narrowSendApproval,
  withdrawSendApproval,
} from './index.js';
import { ID, setup } from '../testing/section-setup.js';

const SCOPE = {
  profileIds: [ID],
  dailyLimit: 5,
  minFit: 0,
  excludedCompanyIds: [],
  answerGroups: ['contact' as const],
};

describe('Send approval through a Call (T-955)', () => {
  it('reads the status, grants, narrows and withdraws with the client in the request', async () => {
    const { api, call } = setup();
    expect(await loadSendApproval(call)).toMatchObject({ ok: true, value: { version: 1 } });
    expect(
      await grantSendApproval(call, { version: 1, scope: SCOPE, client: 'web' }),
    ).toMatchObject({ ok: true });
    expect(await narrowSendApproval(call, SCOPE, 'ios')).toMatchObject({ ok: true });
    expect(await withdrawSendApproval(call, 'android')).toMatchObject({
      ok: true,
      value: { alreadySending: 0 },
    });
    expect(api.seen).toEqual([
      'GET /v1/send-approval',
      'PUT /v1/send-approval',
      'PATCH /v1/send-approval',
      'DELETE /v1/send-approval',
    ]);
    expect(api.bodies[0]).toContain('"client":"web"');
  });
});
