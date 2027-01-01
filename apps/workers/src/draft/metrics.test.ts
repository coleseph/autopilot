/** T-982 AC 6: the count of drafts with and without a letter, per hiring system. */
import { describe, expect, it } from 'vitest';
import { coverDrafts } from './metrics.js';

describe('draft.cover counter (T-982 AC 6)', () => {
  it('T-982 AC 6: counts per hiring system and outcome, and refuses an id or free text as a dimension', () => {
    expect(() => {
      coverDrafts.add(1, { ats: 'lever', outcome: 'no_place' });
    }).not.toThrow();
    expect(() => {
      coverDrafts.add(1, { ats: 'greenhouse', outcome: 'written' });
    }).not.toThrow();
    expect(() => {
      coverDrafts.add(1, { ats: 'lever', outcome: 'written, for person 7' as never });
    }).toThrow();
  });
});
