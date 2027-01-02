import type { StartCounts, StartState } from '@autopilot/contracts';
import { EMPTY_START_STATE, markAsked } from '@autopilot/core';
import { describe, expect, it, vi } from 'vitest';
import type { Tail } from './counter';
import { finishAnswer } from './finish';
import type { Guest, GuestSessions } from './session';

const facts: StartState['facts'] = {
  titles: { value: ['11111111-1111-4111-8111-111111111111'], origin: 'said', confirmed: true },
  where: {
    value: { modes: ['remote'], places: [], states: [] },
    origin: 'said',
    confirmed: true,
  },
};
const state: StartState = { ...EMPTY_START_STATE, facts };
const counts: StartCounts = {
  fits: 412,
  depends: 236,
  undecided: { level: 171, needsSponsorship: 65 },
  fitsStatingPay: 0,
  widenings: [],
};
const tail: Tail = {
  count: { is: 'ok', fits: 412, depends: 236 },
  jobs: { is: 'ok', jobs: [] },
  counts,
};
const guest = (token: string): Guest => ({ id: 'g1', token, key: new Uint8Array(32) });
const words = { get: () => Promise.resolve(null) };

describe('T-865 D8: the questions put are written to `asked`', () => {
  it('writes them with the same write as a fact, and sends the new cookie', async () => {
    const write = vi.fn((_g: Guest | null, _v: number, change: (s: StartState) => StartState) =>
      Promise.resolve({ guest: guest('new'), state: change(state) }),
    );
    const send = vi.fn();
    const out = await finishAnswer(
      { sessions: { write } as unknown as GuestSessions, words, cookie: { send, clear: vi.fn() } },
      { state, tail, guest: guest('old'), noticeVersion: 1, choice: null, rulesOnly: false },
    );
    expect(send).toHaveBeenCalledWith('new');
    expect(out.state.asked).toEqual(['level', 'needsSponsorship']);
    expect(out.state).toEqual(markAsked(state, ['level', 'needsSponsorship']));
    expect(out.next?.is).toBe('ask');
  });

  it('goes out without the question when that write loses a race', async () => {
    const write = vi.fn(() => Promise.reject(new Error('start_busy')));
    const out = await finishAnswer(
      {
        sessions: { write } as unknown as GuestSessions,
        words,
        cookie: { send: vi.fn(), clear: vi.fn() },
      },
      { state, tail, guest: guest('old'), noticeVersion: 1, choice: null, rulesOnly: false },
    );
    expect(out.next).toBeNull();
    expect(out.state.asked).toEqual([]);
    expect(out.lines[0]?.text).toBe('412 jobs fit that.');
  });
});
