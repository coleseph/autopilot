import type { JobMailItem } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { groupItems, itemSentence } from './view.js';

const item = (o: Partial<JobMailItem>): JobMailItem => ({
  id: '11111111-1111-4111-8111-111111111111',
  group: 'other',
  category: 'other',
  senderDomain: 'acme.com',
  receivedAt: '2027-01-04T10:00:00.000Z',
  state: 'sorted',
  heldReason: null,
  way: 'application',
  applicationId: null,
  toldAt: null,
  readable: false,
  ...o,
});

describe('job mail view (T-1015)', () => {
  it('puts the group that needs the person first and rejections last, and drops empty groups', () => {
    const groups = groupItems([
      item({ group: 'rejections' }),
      item({ group: 'needs_you' }),
      item({ group: 'sign_in' }),
    ]);
    expect(groups.map((g) => g.key)).toEqual(['needs_you', 'sign_in', 'rejections']);
  });

  it('names the sender domain as plain text', () => {
    expect(itemSentence(item({ category: 'interview_scheduling', group: 'needs_you' }))).toBe(
      'Interview request from acme[.]com.',
    );
  });

  it('shows look-alike letters in their xn-- form', () => {
    expect(itemSentence(item({ senderDomain: 'аcme.com' }))).toContain('xn--');
  });

  it('says why a message is held', () => {
    const s = itemSentence(item({ state: 'held', heldReason: 'virus', group: 'needs_you' }));
    expect(s).toContain('a virus was found');
  });

  it('says sign-in mail was sent on and shows nothing else of it', () => {
    const s = itemSentence(item({ category: 'verification_code', group: 'sign_in' }));
    expect(s).toContain('Sign-in mail');
    expect(s).toContain('Sent on to your inbox');
  });

  it('after the kept time the row says what it was, without text (T-1015 AC 4)', () => {
    const s = itemSentence(
      item({
        state: 'deleted',
        category: 'interview_scheduling',
        group: 'needs_you',
        heldReason: 'spam',
      }),
    );
    expect(s).toContain('Interview request');
    expect(s).toContain('text is gone');
  });
});
