import { ApiError, type SendView } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import type { Call } from '../call.js';
import { fail } from '../outcome.js';
import { pressSend, SEND_OUTCOME_TEXT, SEND_TEXT, sendModel, sendOutcomeOf } from './send.js';

const H = (c: string) => c.repeat(64);
const view: SendView = {
  offered: true,
  refusal: null,
  draftVersion: 3,
  statements: [
    { key: H('a'), text: 'I certify this is true.', options: [], hash: H('1') },
    { key: H('b'), text: 'I agree to the privacy notice.', options: ['Yes'], hash: H('2') },
  ],
  viewHash: H('f'),
  press: null,
};
const refusal = (code: string) =>
  new ApiError(409, {
    error: { code: 'conflict', message: 'x', details: [{ path: 'send', code }] },
  } as never);

/** A call that records request bodies and answers `answer`. */
function recording(answer: () => Response | Error) {
  const bodies: unknown[] = [];
  const call: Call = async (fn) => {
    try {
      return {
        ok: true,
        value: await fn({
          baseUrl: 'https://api.test',
          fetch: ((_url: unknown, init?: { body?: unknown }) => {
            bodies.push(typeof init?.body === 'string' ? JSON.parse(init.body) : null);
            const a = answer();
            return a instanceof Error ? Promise.reject(a) : Promise.resolve(a);
          }) as never,
        }),
      };
    } catch {
      return fail('unavailable');
    }
  };
  return { call, bodies };
}
const okResponse = () =>
  new Response(JSON.stringify({ state: 'approved', pressedAt: '2026-12-31T00:00:00.000Z' }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

describe('the Send section (T-1011)', () => {
  it('T-1011 AC 4: no statement is agreed until the person ticks it, and Send stays off until all are', () => {
    const none = sendModel(view, [], true);
    expect(none.offered).toBe(true);
    expect(none.statements.map((s) => s.agreed)).toEqual([false, false]);
    expect(none.canSend).toBe(false);
    expect(none.blocker).toBe(SEND_TEXT.needAgreement);
    const one = sendModel(view, [H('a')], true);
    expect(one.statements.map((s) => s.agreed)).toEqual([true, false]);
    expect(one.canSend).toBe(false);
    // A key that is not on the screen agrees to nothing.
    expect(sendModel(view, [H('a'), H('c')], true).canSend).toBe(false);
    expect(sendModel(view, [H('b'), H('a')], true)).toMatchObject({ canSend: true, blocker: null });
    // The statements are shown word for word.
    expect(none.statements.map((s) => s.text)).toEqual([
      'I certify this is true.',
      'I agree to the privacy notice.',
    ]);
  });

  it('shows nothing where Send is not offered, and says so once pressed', () => {
    const hidden = {
      offered: false,
      pressed: false,
      statements: [],
      canSend: false,
      blocker: null,
      notice: null,
    };
    expect(sendModel(null, [], true)).toEqual(hidden);
    expect(sendModel({ ...view, offered: false, refusal: 'route_closed' }, [], true)).toEqual(
      hidden,
    );
    expect(sendModel({ ...view, viewHash: null }, [], true)).toEqual(hidden);
    expect(
      sendModel(
        { ...view, offered: false, press: { status: 'pending', pressedAt: 'x' } },
        [],
        true,
      ),
    ).toMatchObject({ offered: false, pressed: true, canSend: false });
    // Ready statements, but the review itself is not ready (a first letter to approve, say).
    expect(sendModel(view, [H('a'), H('b')], false)).toMatchObject({
      canSend: false,
      blocker: SEND_TEXT.notReady,
    });
    // No statements on the form: Send needs only the press.
    expect(sendModel({ ...view, statements: [] }, [], true).canSend).toBe(true);
  });

  it('sends an agreement only for the statements the person ticked, with the screen’s hash', async () => {
    const { call, bodies } = recording(okResponse);
    const KEY = '018f0000-0000-7000-8000-0000000000b2';
    const ID = '018f0000-0000-7000-8000-0000000000a1';
    expect(await pressSend(call, ID, view, [H('b')], KEY)).toEqual({
      ok: true,
      value: { ok: true },
    });
    expect(bodies[0]).toEqual({
      clientKey: KEY,
      draftVersion: 3,
      viewHash: H('f'),
      statements: [{ key: H('b'), hash: H('2'), agreed: true }],
    });
    await pressSend(call, ID, view, [H('a'), H('b')], KEY, true);
    expect(bodies[1]).toMatchObject({ approveCoverTemplate: true });
    expect((bodies[1] as { statements: unknown[] }).statements).toHaveLength(2);
    // Without a hash there is nothing to press: no request is made.
    expect(await pressSend(call, ID, { ...view, viewHash: null }, [], KEY)).toEqual({
      ok: true,
      value: { ok: false, kind: 'not_offered' },
    });
    expect(bodies).toHaveLength(2);
  });

  it('words every refusal, and says nothing was sent', async () => {
    expect(sendOutcomeOf(refusal('view_changed'))).toEqual({ ok: false, kind: 'view_changed' });
    expect(sendOutcomeOf(refusal('statement_not_agreed')).ok).toBe(false);
    for (const code of [
      'route_closed',
      'sending_stopped',
      'terms',
      'needs_own_browser',
      'already_sent',
    ])
      expect(sendOutcomeOf(refusal(code)), code).toEqual({ ok: false, kind: 'not_offered' });
    expect(sendOutcomeOf(refusal('not_in_review'))).toEqual({ ok: false, kind: 'state' });
    expect(sendOutcomeOf(refusal('approved'))).toEqual({ ok: false, kind: 'state' });
    expect(sendOutcomeOf(new Error('x'))).toEqual({ ok: false, kind: 'unavailable' });
    for (const kind of [
      'view_changed',
      'statement_not_agreed',
      'not_offered',
      'unavailable',
    ] as const)
      expect(SEND_OUTCOME_TEXT[kind]).toContain('Nothing was sent');
    const { call } = recording(() => refusal('view_changed'));
    expect(
      await pressSend(
        call,
        '018f0000-0000-7000-8000-0000000000a1',
        view,
        [H('a'), H('b')],
        '018f0000-0000-7000-8000-0000000000b2',
      ),
    ).toEqual({ ok: true, value: { ok: false, kind: 'view_changed' } });
  });
  it('T-1011: a press with no answer is never worded "nothing was sent" (it may have been stored)', async () => {
    const ID = '018f0000-0000-7000-8000-0000000000a1';
    const KEY = '018f0000-0000-7000-8000-0000000000b2';
    const noAnswer = recording(() => new Error('socket closed'));
    expect(await pressSend(noAnswer.call, ID, view, [H('a'), H('b')], KEY)).toEqual({
      ok: true,
      value: { ok: false, kind: 'unconfirmed' },
    });
    const apiError = (status: number, code: string) =>
      new ApiError(status, { error: { code, message: 'x' } } as never);
    const serverError = recording(() => apiError(500, 'internal'));
    expect(await pressSend(serverError.call, ID, view, [H('a'), H('b')], KEY)).toEqual({
      ok: true,
      value: { ok: false, kind: 'unconfirmed' },
    });
    expect(SEND_OUTCOME_TEXT.unconfirmed).not.toContain('Nothing was sent');
    expect(SEND_OUTCOME_TEXT.unconfirmed).toContain('Reload this page');
    // A refusal the server answered before storing anything is still passed on as such.
    const signedOut = recording(() => apiError(401, 'unauthenticated'));
    expect(await pressSend(signedOut.call, ID, view, [H('a'), H('b')], KEY)).toEqual(
      fail('unavailable'),
    );
  });

  it('T-1011 (T-998 AC 9): a job at an excluded employer is not offered Send, and says why', () => {
    const held = { ...view, offered: false, refusal: 'employer_confirm_needed' as const };
    expect(sendModel(held, [], true)).toMatchObject({
      offered: false,
      notice: SEND_OUTCOME_TEXT.employer_confirm_needed,
    });
    expect(sendOutcomeOf(refusal('employer_confirm_needed'))).toEqual({
      ok: false,
      kind: 'employer_confirm_needed',
    });
    expect(SEND_OUTCOME_TEXT.employer_confirm_needed).toContain('Confirm the employer');
  });
});
