import { describe, expect, it } from 'vitest';
import {
  checkSelfIdChoices,
  DECLINE,
  missingRequired,
  REQUIRED_SELF_ID_KEYS,
  SELF_ID_QUESTIONS,
} from './self-id.js';

describe('self-ID questions', () => {
  it('offer a decline option and carry an explanation on every question', () => {
    for (const q of SELF_ID_QUESTIONS) {
      expect(q.options.some((o) => o.id === DECLINE)).toBe(true);
      expect(q.explanation).toMatch(/encrypted/);
      expect(q.explanation).toMatch(/AI/);
    }
  });

  it('require gender, race, ethnicity, veteran and disability', () => {
    expect([...REQUIRED_SELF_ID_KEYS].sort()).toEqual(
      [
        'disability_status',
        'eeo_gender',
        'eeo_hispanic_latino',
        'eeo_race',
        'veteran_status',
      ].sort(),
    );
  });

  it('validates choices and keeps declining on its own', () => {
    expect(checkSelfIdChoices('eeo_gender', ['female'])).toEqual({ ok: true, choices: ['female'] });
    expect(checkSelfIdChoices('eeo_gender', [DECLINE])).toEqual({ ok: true, choices: [DECLINE] });
    expect(checkSelfIdChoices('eeo_gender', [])).toEqual({ ok: false, code: 'empty' });
    expect(checkSelfIdChoices('eeo_gender', ['x'])).toEqual({ ok: false, code: 'unknown_option' });
    expect(checkSelfIdChoices('eeo_gender', ['male', 'female'])).toEqual({
      ok: false,
      code: 'too_many',
    });
    expect(checkSelfIdChoices('eeo_race', ['asian', 'white'])).toEqual({
      ok: true,
      choices: ['asian', 'white'],
    });
    expect(checkSelfIdChoices('eeo_race', ['asian', DECLINE])).toEqual({
      ok: false,
      code: 'decline_with_others',
    });
    expect(checkSelfIdChoices('nope', ['x'])).toEqual({ ok: false, code: 'unknown_question' });
  });

  it('reports what is still missing', () => {
    expect(missingRequired(new Set())).toHaveLength(5);
    expect(missingRequired(new Set(REQUIRED_SELF_ID_KEYS))).toEqual([]);
  });
});
