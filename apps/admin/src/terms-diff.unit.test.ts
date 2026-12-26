import { describe, expect, it } from 'vitest';
import { DIFF_MAX_SENTENCES, DIFF_SHOWN, diffTermsText } from './terms-diff.js';

describe('terms page difference (T-953 part 2c)', () => {
  it('shows only the sentences that were removed and added', () => {
    const d = diffTermsText(
      'you may use the service. automated access is allowed. we may change these terms.',
      'you may use the service. automated access is not allowed. we may change these terms.',
    );
    expect(d.removed).toEqual(['automated access is allowed.']);
    expect(d.added).toEqual(['automated access is not allowed.']);
    expect(d.tooLarge).toBe(false);
  });

  it('reports no difference for the same text', () => {
    expect(diffTermsText('a b. c d.', 'a b. c d.')).toEqual({
      removed: [],
      added: [],
      tooLarge: false,
    });
  });

  it('handles a page with nothing before it or nothing after it', () => {
    expect(diffTermsText('', 'one. two.').added).toEqual(['one.', 'two.']);
    expect(diffTermsText('one. two.', '').removed).toEqual(['one.', 'two.']);
  });

  it('refuses a page too large to compare and caps the lines shown', () => {
    const big = Array.from({ length: DIFF_MAX_SENTENCES + 1 }, (_, i) => `s${String(i)}.`).join(
      ' ',
    );
    expect(diffTermsText(big, 'x.')).toEqual({ removed: [], added: [], tooLarge: true });
    const many = Array.from({ length: DIFF_SHOWN + 20 }, (_, i) => `n${String(i)}.`).join(' ');
    expect(diffTermsText('', many).added).toHaveLength(DIFF_SHOWN);
  });
});
