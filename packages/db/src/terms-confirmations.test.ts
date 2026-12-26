import type { TermsConfirmation } from '@autopilot/contracts';
import { describe, expect, it, vi } from 'vitest';
import { confirmationsOrNone } from './terms-confirmations.js';

const ONE: TermsConfirmation = {
  system: 'greenhouse',
  employer: null,
  entryHash: 'a'.repeat(64),
  capacity: 'owner',
  confirmedBy: 'staff-1',
  withdrawnAt: null,
};

describe('confirmationsOrNone (T-953, SubmitGate read)', () => {
  it('T-953 AC 2: passes the confirmations through when the read succeeds', async () => {
    expect(await confirmationsOrNone(() => Promise.resolve([ONE]), 1000)).toEqual([ONE]);
  });

  it('T-953 AC 2: an error is no confirmations, so the send is one click', async () => {
    expect(await confirmationsOrNone(() => Promise.reject(new Error('db down')), 1000)).toEqual([]);
    expect(
      await confirmationsOrNone(() => {
        throw new Error('sync');
      }, 1000),
    ).toEqual([]);
  });

  it('T-953 AC 2: a read that outlasts the timeout is no confirmations', async () => {
    vi.useFakeTimers();
    try {
      // Never answers: only the timeout can end the wait.
      const slow = () => new Promise<TermsConfirmation[]>(() => undefined);
      const pending = confirmationsOrNone(slow, 10);
      await vi.advanceTimersByTimeAsync(10);
      expect(await pending).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('T-953 AC 2: nothing is remembered: a later read is read again', async () => {
    let calls = 0;
    const read = () => Promise.resolve(calls++ === 0 ? [ONE] : []);
    expect(await confirmationsOrNone(read, 1000)).toEqual([ONE]);
    expect(await confirmationsOrNone(read, 1000)).toEqual([]);
  });
});
