/** T-754 D17: "Sent, you told me" is its own mark, apart from a site's confirmation. */
import { describe, expect, it } from 'vitest';
import { fromListItem } from './api.js';
import { STATE_LABEL, stateLabelOf } from './view.js';

describe('stateLabelOf', () => {
  it('says "Sent, you told me" only when the person said so and no site confirmed it', () => {
    expect(stateLabelOf({ state: 'submitted', sentReported: true })).toBe('Sent, you told me');
    expect(stateLabelOf({ state: 'submitted', sentReported: false })).toBe(STATE_LABEL.submitted);
    expect(stateLabelOf({ state: 'approved' })).toBe(STATE_LABEL.approved);
  });

  it('the list item carries the mark', () => {
    const item = {
      id: '0190a0b0-0000-7000-8000-000000000001',
      title: 'Engineer',
      company: 'Example Co',
      profile: 'Backend',
      state: 'submitted' as const,
      lane: 'one_tap' as const,
      updatedAt: '2027-01-01T00:00:00.000Z',
      strength: 80,
      ready: false,
      sentReported: true,
    };
    expect(stateLabelOf(fromListItem(item))).toBe('Sent, you told me');
  });
});
