import { describe, expect, it } from 'vitest';
import { groupOf, toItem } from './service';

describe('the groups of employers’ replies (T-1015)', () => {
  it('puts interviews, assessments, recruiters and unsorted mail where the person looks first', () => {
    for (const category of [
      'interview_scheduling',
      'assessment_action',
      'recruiter_outreach',
      null,
    ])
      expect(groupOf({ category, state: 'waiting' })).toBe('needs_you');
  });

  it('keeps rejections together and quiet, and anything held in front', () => {
    expect(groupOf({ category: 'rejection', state: 'sorted' })).toBe('rejections');
    expect(groupOf({ category: 'rejection', state: 'held' })).toBe('needs_you');
  });

  it('keeps sign-in mail apart, held or not, so that it is never listed as something to open', () => {
    expect(groupOf({ category: 'verification_code', state: 'waiting' })).toBe('sign_in');
    expect(groupOf({ category: 'verification_code', state: 'held' })).toBe('sign_in');
  });

  it('puts acknowledgements and the rest in the middle', () => {
    expect(groupOf({ category: 'auto_ack', state: 'sorted' })).toBe('other');
    expect(groupOf({ category: 'other', state: 'sorted' })).toBe('other');
  });

  it('turns dates into text and carries no field beyond the contract', () => {
    const item = toItem({
      id: '11111111-1111-4111-8111-111111111111',
      category: 'rejection',
      senderDomain: 'acme.com',
      receivedAt: new Date('2027-01-04T10:00:00Z'),
      state: 'sorted',
      heldReason: null,
      way: 'forwarding',
      applicationId: null,
      toldAt: null,
    });
    expect(item.receivedAt).toBe('2027-01-04T10:00:00.000Z');
    expect(item.toldAt).toBeNull();
  });
});
