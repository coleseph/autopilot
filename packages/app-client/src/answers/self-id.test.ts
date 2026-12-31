import { SELF_ID_QUESTIONS } from '@autopilot/core';
import { describe, expect, it } from 'vitest';
import {
  blockingQuestions,
  canContinue,
  initialSelections,
  pendingSubmissions,
  toggleChoice,
  type SelfIdQuestionStatus,
} from './self-id.js';

const QUESTIONS: SelfIdQuestionStatus[] = SELF_ID_QUESTIONS.map((q) => ({
  ...q,
  options: q.options.map((o) => ({ ...o })),
  answered: false,
}));
const q = (key: string): SelfIdQuestionStatus => {
  const found = QUESTIONS.find((x) => x.intentKey === key);
  if (!found) throw new Error(key);
  return found;
};

describe('self-ID screen rules (T-905 AC 3)', () => {
  it('starts with nothing selected and Continue disabled', () => {
    expect(initialSelections()).toEqual({});
    expect(canContinue(QUESTIONS, initialSelections())).toBe(false);
    expect(blockingQuestions(QUESTIONS, {})).toHaveLength(5);
  });

  it('lets declining satisfy a question, and declining stands alone', () => {
    let s = toggleChoice(q('eeo_race'), {}, 'asian');
    s = toggleChoice(q('eeo_race'), s, 'white');
    expect(s['eeo_race']).toEqual(['asian', 'white']);
    s = toggleChoice(q('eeo_race'), s, 'decline');
    expect(s['eeo_race']).toEqual(['decline']);
    s = toggleChoice(q('eeo_race'), s, 'asian');
    expect(s['eeo_race']).toEqual(['asian']);
  });

  it('single-select replaces and can be cleared; unknown options are ignored', () => {
    let s = toggleChoice(q('eeo_gender'), {}, 'male');
    s = toggleChoice(q('eeo_gender'), s, 'female');
    expect(s['eeo_gender']).toEqual(['female']);
    expect(toggleChoice(q('eeo_gender'), s, 'zzz')).toBe(s);
    expect(toggleChoice(q('eeo_gender'), s, 'female')['eeo_gender']).toEqual([]);
  });

  it('enables Continue once every required question has a choice, and ignores optional ones', () => {
    let s = {};
    for (const key of [
      'eeo_gender',
      'eeo_race',
      'eeo_hispanic_latino',
      'veteran_status',
      'disability_status',
    ]) {
      s = toggleChoice(q(key), s, 'decline');
    }
    expect(canContinue(QUESTIONS, s)).toBe(true);
    expect(pendingSubmissions(s)).toHaveLength(5);
  });

  it('does not block on questions the server already has an answer for', () => {
    const answered = QUESTIONS.map((x) => ({ ...x, answered: true }));
    expect(canContinue(answered, {})).toBe(true);
    expect(pendingSubmissions({})).toEqual([]);
  });
});
