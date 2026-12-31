import { START_NOTICE, type StartAnswer } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { chatState, failedState, readPost } from './start-chat.js';

const form = (fields: Record<string, string>): FormData => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

const answer = (over: Partial<StartAnswer> = {}): StartAnswer => ({
  state: { v: 1, facts: {}, asked: [], skipped: [], declined: [] },
  count: { is: 'ok', fits: 412, depends: 236 },
  jobs: { is: 'ok', jobs: [] },
  rulesOnly: false,
  choice: null,
  lines: [{ id: 'count', text: '412 jobs fit that.' }],
  next: null,
  panel: [],
  payCheck: null,
  ...over,
});

describe('T-867: what a post of the chat means', () => {
  it('reads a typed message, with the notice version and the number that was shown', () => {
    expect(readPost(form({ text: ' backend engineer, remote ', shown: '412' }))).toEqual({
      kind: 'message',
      body: {
        noticeVersion: START_NOTICE.version,
        shown: { fits: 412 },
        text: 'backend engineer, remote',
      },
    });
  });

  it('reads an example button and the plain form as messages', () => {
    expect(readPost(form({ example: 'Nurse near Phoenix' }))).toMatchObject({
      body: { text: 'Nurse near Phoenix' },
    });
    expect(
      readPost(form({ plainWork: 'Nurse', plainPlace: 'Phoenix', plainPay: '$90k' })),
    ).toMatchObject({ body: { text: 'Nurse in Phoenix $90k' } });
  });

  it('reads a tapped answer, a skip, a removal and a declined widening as changes of facts', () => {
    expect(readPost(form({ tap: JSON.stringify({ level: 'senior' }) }))).toMatchObject({
      kind: 'facts',
      body: { set: { level: 'senior' }, remove: [], skip: [] },
    });
    expect(readPost(form({ skip: 'level' }))).toMatchObject({ body: { skip: ['level'] } });
    expect(readPost(form({ remove: 'where' }))).toMatchObject({ body: { remove: ['where'] } });
    expect(readPost(form({ decline: 'add_remote' }))).toMatchObject({
      body: { decline: ['add_remote'] },
    });
  });

  it('reads the pay question: the figure goes back with the word the person chose', () => {
    const pay = { amount: 90000, period: 'year', currency: 'USD' };
    expect(readPost(form({ payBasis: JSON.stringify({ pay, basis: 'total' }) }))).toMatchObject({
      body: { payBasis: { pay, basis: 'total' } },
    });
  });

  it('refuses what is not a fact, an empty post, and a pay figure out of range', () => {
    expect(readPost(form({ tap: JSON.stringify({ level: 'wizard' }) }))).toBeNull();
    expect(readPost(form({ tap: '{not json' }))).toBeNull();
    expect(readPost(form({ text: '   ' }))).toBeNull();
    const pay = { amount: 99999999, period: 'year', currency: 'USD' };
    expect(readPost(form({ payBasis: JSON.stringify({ pay, basis: 'base' }) }))).toBeNull();
  });

  it('reads Clear everything', () => {
    expect(readPost(form({ intent: 'clear' }))).toEqual({ kind: 'clear' });
  });
});

describe('T-867: the state after an answer', () => {
  it('adds what the person said and the lines of the answer to the turns', () => {
    const s = chatState({ answer: answer(), said: 'backend engineer', previous: [] });
    expect(s.turns).toEqual([
      { who: 'you', text: 'backend engineer' },
      { who: 'bot', text: '412 jobs fit that.' },
    ]);
    expect(s.view.fits).toBe('412');
  });

  it('keeps what the page had when a call fails', () => {
    const s = chatState({ answer: answer() });
    expect(failedState(s, 'busy')).toMatchObject({ failure: 'busy', turns: s.turns });
  });
});
