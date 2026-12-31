import { describe, expect, it } from 'vitest';
import {
  grantSendApproval,
  loadSendApproval,
  narrowSendApproval,
  withdrawSendApproval,
} from './index.js';
import { ID, setup } from '../testing/section-setup.js';
import { run } from '../run.js';
import type { Call } from '../call.js';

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

function answering(status: number, code: string): Call {
  const fetchFn = () =>
    Promise.resolve(
      new Response(JSON.stringify({ error: { code, message: 'x', traceId: 't' } }), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    );
  return (fn) =>
    run(
      {
        kind: 'bearer',
        preflight: () => null,
        options: () => Promise.resolve({ baseUrl: 'https://api.test', fetch: fetchFn as never }),
        randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
      },
      fn,
    );
}

describe('Send approval stale wording (T-955)', () => {
  it('turns a 409 into stale for grant and narrow, and not any other refusal', async () => {
    const conflict = answering(409, 'conflict');
    expect(await grantSendApproval(conflict, { version: 1, scope: SCOPE, client: 'web' })).toEqual({
      ok: true,
      value: 'stale',
    });
    expect(await narrowSendApproval(conflict, SCOPE, 'web')).toEqual({ ok: true, value: 'stale' });
    const other = answering(404, 'not_found');
    expect((await grantSendApproval(other, { version: 1, scope: SCOPE, client: 'web' })).ok).toBe(
      false,
    );
    expect((await narrowSendApproval(other, SCOPE, 'web')).ok).toBe(false);
  });
});
