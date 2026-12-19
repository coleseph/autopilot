/** T-205 S1 / AB-16: global exemplars change only after review or k >= 5 established accounts. */
import { describe, expect, it } from 'vitest';
import { createLexicon } from '../lexicon.js';
import { decidePromotion, PROMOTION_K, type ExemplarCandidate } from '../review.js';
import { TAXONOMY } from '../taxonomy/index.js';

const lexicon = createLexicon(TAXONOMY);
const c = (over: Partial<ExemplarCandidate>): ExemplarCandidate => ({
  intent: 'why_this_role',
  normalizedText: 'what made you apply to us today',
  establishedAccounts: PROMOTION_K,
  reviewedBy: null,
  ...over,
});
const decide = (over: Partial<ExemplarCandidate>) => decidePromotion(c(over), TAXONOMY, lexicon);

describe('exemplar promotion', () => {
  it('promotes a standard intent at k distinct established accounts, not below', () => {
    expect(PROMOTION_K).toBe(5);
    expect(decide({})).toEqual({ promote: true, via: 'consensus' });
    expect(decide({ establishedAccounts: PROMOTION_K - 1 })).toEqual({
      promote: false,
      reason: 'not_enough_accounts',
    });
  });

  it('never auto-promotes a risky intent, however many accounts agree', () => {
    for (const d of TAXONOMY.filter((x) => x.risk === 'risky')) {
      const r = decide({
        intent: d.key,
        normalizedText: 'tell us a little about how you identify',
        establishedAccounts: 10_000,
      });
      expect(r, d.key).toEqual({ promote: false, reason: 'risky_needs_review' });
    }
  });

  it('a reviewer can approve a risky exemplar', () => {
    expect(
      decide({
        intent: 'eeo_race',
        normalizedText: 'tell us a little about how you identify',
        reviewedBy: 'staff-1',
        establishedAccounts: 0,
      }),
    ).toEqual({
      promote: true,
      via: 'review',
    });
  });

  it.each([
    [{ intent: 'nope' }, 'unknown_intent'],
    [{ normalizedText: 'Has Caps' }, 'bad_text'],
    [{ normalizedText: 'ab' }, 'bad_text'],
    [{ normalizedText: 'call me on 4155550123' }, 'looks_personal'],
    [{ normalizedText: 'i live at 12 main st' }, 'looks_personal'],
    [{ normalizedText: 'veteran status' }, 'lexicon_conflict'],
  ] as const)('rejects %j (%s), even after review', (over, reason) => {
    expect(decide({ ...over, reviewedBy: 'staff-1' })).toEqual({ promote: false, reason });
  });
});
