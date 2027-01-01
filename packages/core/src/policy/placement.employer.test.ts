/** T-998: the three current-employer reasons, each with its exact words and category (rows beside the T-956 table). */
import { describe, expect, it } from 'vitest';
import { placeApplication } from './placement.js';
import { EMPLOYER_REASON_CODES, not, with_ } from './test-helpers.js';

const WORDS = {
  employer_unanswered:
    'One click: we need to know who you work for now before anything is sent for you. Answer that first.',
  employer_never:
    'One click: this is your current employer, and you chose never to apply there automatically.',
  employer_uncertain:
    'One click: this company may be your current employer. Confirm before anything is sent for you.',
} as const;

describe('placeApplication current employer (T-998)', () => {
  it.each(EMPLOYER_REASON_CODES)(
    'T-998 AC 1: %s leaves one click with its own words and sends nothing by itself',
    (code) => {
      const p = placeApplication(with_({ cover: not(code) }));
      expect(p.outcome).toBe('click');
      expect(p.reasons).toEqual([
        { code, outcome: 'click', category: 'user_choice', message: WORDS[code] },
      ]);
    },
  );

  it('the words name no employer', () => {
    for (const m of Object.values(WORDS)) expect(m).not.toMatch(/[A-Z][a-z]+ (Inc|Corp|LLC)/u);
  });
});
