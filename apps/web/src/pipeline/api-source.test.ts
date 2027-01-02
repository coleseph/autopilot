import { ApplicationDetailView, ApplicationListItem } from '@autopilot/contracts';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/headers', () => ({ cookies: () => Promise.resolve({ getAll: () => [] }) }));

const { categoryLabel, fromDetail, fromListItem } = await import('./api-source.js');

const ID = '11111111-1111-4111-8111-111111111111';
const item = {
  id: ID,
  title: 'Engineer',
  company: 'Acme',
  profile: 'Backend',
  state: 'submitted' as const,
  lane: 'one_tap' as const,
  updatedAt: '2026-12-19T10:00:00.000Z',
  strength: 80,
  ready: false,
  sentReported: false,
};

describe('api pipeline source mappers (T-707)', () => {
  it('labels email categories without any message content', () => {
    expect(categoryLabel('interview_request')).toBe('Interview request');
    expect(categoryLabel(null)).toBe('Email');
    expect(categoryLabel('')).toBe('Email');
  });

  it('maps a list item with empty detail sections', () => {
    const p = fromListItem(item);
    expect(p).toMatchObject({ id: ID, state: 'submitted', strength: 80 });
    expect(p.timeline).toEqual([]);
    expect(p.emails).toEqual([]);
  });

  it('maps the detail: part labels, timeline wording, email label and date', () => {
    const p = fromDetail({
      ...item,
      strengthParts: [{ key: 'compFit', score: 70 }],
      timeline: [
        { at: item.updatedAt, fromState: null, toState: 'queued', actor: 'system' },
        { at: item.updatedAt, fromState: 'queued', toState: 'submitted', actor: 'user' },
      ],
      emails: [{ id: ID, category: 'rejection', receivedAt: null }],
      postingUnderReview: false,
      repliesToInbox: false,
    });
    expect(p.strengthParts).toEqual([{ label: 'Pay fit', score: 70 }]);
    expect(p.timeline.map((t) => t.label)).toEqual([
      expect.stringMatching(/^Started as /),
      expect.stringMatching(/^Moved to /),
    ]);
    expect(p.timeline[1]?.actor).toBe('you');
    expect(p.emails).toEqual([{ id: ID, kindLabel: 'Rejection', receivedAt: '' }]);
  });

  it('CO-16: carries the under-review flag from the detail, and never from a list item', () => {
    const detail = { strengthParts: [], timeline: [], emails: [], repliesToInbox: false };
    expect(fromDetail({ ...item, ...detail, postingUnderReview: true }).postingUnderReview).toBe(
      true,
    );
    expect(fromDetail({ ...item, ...detail, postingUnderReview: false }).postingUnderReview).toBe(
      false,
    );
    expect(fromListItem(item).postingUnderReview).toBe(false);
  });

  it('T-1014: carries where the replies go, and never from a list item', () => {
    const rest = { strengthParts: [], timeline: [], emails: [], postingUnderReview: false };
    for (const repliesToInbox of [true, false])
      expect(fromDetail({ ...item, ...rest, repliesToInbox }).repliesToInbox).toBe(repliesToInbox);
    expect(fromListItem(item).repliesToInbox).toBe(false);
  });
});

describe('response contracts carry no S3 or message content (AC 4)', () => {
  it('has no sensitive or message-body key', () => {
    const keys = [
      ...Object.keys(ApplicationListItem.shape),
      ...Object.keys(ApplicationDetailView.shape),
    ].join(' ');
    expect(keys).not.toMatch(
      /eeo|disab|veteran|criminal|birth|dob|ssn|gender|race|subject|sender|body|answers?/i,
    );
  });
});
