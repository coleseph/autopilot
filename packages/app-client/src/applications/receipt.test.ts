import { APPLICATION_STATES, ApiError } from '@autopilot/contracts';
import { PRE_SUBMIT_STATES, TRANSITIONS } from '@autopilot/core';
import { describe, expect, it } from 'vitest';
import type { Call } from '../call.js';
import { fail } from '../outcome.js';
import { RECEIPT_ANSWER } from '../testing/answers/applications.js';
import { ID, setup } from '../testing/section-setup.js';
import {
  WITHDRAW_NOTE,
  canWithdraw,
  loadReceipt,
  receiptLines,
  withdrawApplication,
  type Receipt,
} from './index.js';

const RECEIPT = RECEIPT_ANSWER as Receipt;
const throwing =
  (err: Error): Call =>
  async (fn) => {
    try {
      return {
        ok: true,
        value: await fn({ baseUrl: 'https://api.test', fetch: () => Promise.reject(err) }),
      };
    } catch {
      return fail('unavailable');
    }
  };
const conflict = new ApiError(409, {
  error: { code: 'conflict', message: 'x', details: [{ path: 'state', code: 'offer' }] },
} as never);

describe('the receipt of an application sent in the app (T-969)', () => {
  it('reads the receipt and takes the application back', async () => {
    const { api, call } = setup();
    expect(await loadReceipt(call, ID)).toEqual({ ok: true, value: RECEIPT });
    expect(await withdrawApplication(call, ID)).toEqual({ ok: true, value: { ok: true } });
    expect(api.seen).toEqual([
      `GET /v1/applications/${ID}/receipt`,
      `POST /v1/applications/${ID}/withdraw`,
    ]);
  });

  it('tells a refusal to withdraw from an answer that never came', async () => {
    expect(await withdrawApplication(throwing(conflict), ID)).toEqual({
      ok: true,
      value: { ok: false, kind: 'state' },
    });
    expect(await withdrawApplication(throwing(new TypeError('network')), ID)).toEqual(
      fail('unavailable'),
    );
  });

  it('says who sent it, when it was opened and when it was taken back', () => {
    expect(receiptLines(RECEIPT)).toEqual([
      'You sent this to Acme on 2026-12-31.',
      'The company has not opened it.',
    ]);
    expect(
      receiptLines({
        ...RECEIPT,
        sentBy: 'automatic',
        openedOn: ['2027-01-02', '2027-01-03'],
        withdrawnAt: '2027-01-04T10:00:00.000Z',
      }),
    ).toEqual([
      'Autopilot sent this under your approval to Acme on 2026-12-31.',
      'The company opened it on 2027-01-02, 2027-01-03.',
      'You took it back on 2027-01-04. The company can no longer open it.',
    ]);
  });

  it('offers to withdraw wherever the state machine allows it after a send, and once', () => {
    const before = new Set<string>([...PRE_SUBMIT_STATES, 'needs_you', 'failed_retryable']);
    const allowed = TRANSITIONS.withdraw.from.filter((s) => !before.has(s));
    expect(APPLICATION_STATES.filter((s) => canWithdraw(s, RECEIPT)).sort()).toEqual(
      [...allowed].sort(),
    );
    const taken = { ...RECEIPT, withdrawnAt: '2027-01-04T10:00:00.000Z' };
    expect(canWithdraw('submitted', taken)).toBe(false);
  });

  it('warns about downloaded copies in the words of design condition 13', () => {
    expect(WITHDRAW_NOTE).toBe(
      'The employer can no longer open it. A copy they already downloaded is theirs.',
    );
  });
});
