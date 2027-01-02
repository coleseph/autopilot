import { describe, expect, it } from 'vitest';
import type { PipelineApplication } from '../pipeline/view.js';
import { FOLLOW_UP_AFTER_DAYS, SECTION_CAP, buildToday, daysSince, isEmpty } from './view.js';

const NOW = new Date('2026-12-19T12:00:00.000Z');

function app(
  id: string,
  state: PipelineApplication['state'],
  updatedAt: string,
  strength: number | null = 80,
): PipelineApplication {
  return {
    id,
    title: 'Engineer',
    company: 'Acme',
    profile: 'Backend',
    state,
    lane: 'one_tap',
    updatedAt,
    strength,
    strengthParts: [],
    timeline: [],
    emails: [],
    postingUnderReview: false,
    repliesToInbox: false,
    hasReceipt: false,
  };
}

describe('today view (T-511)', () => {
  it('is empty with no applications', () => {
    expect(isEmpty(buildToday([], NOW))).toBe(true);
  });

  it('puts awaiting-review applications under One-tap, linking to the review screen', () => {
    const v = buildToday([app('a', 'awaiting_review', '2026-12-18T00:00:00Z')], NOW);
    expect(v.oneTap.entries).toHaveLength(1);
    expect(v.oneTap.entries[0]?.href).toBe('/review/a');
    expect(v.oneTap.entries[0]?.note).toContain('Strength 80 of 100');
    expect(v.interviews.entries).toHaveLength(0);
  });

  it('omits strength when matching has not finished', () => {
    const v = buildToday([app('a', 'awaiting_review', '2026-12-18T00:00:00Z', null)], NOW);
    expect(v.oneTap.entries[0]?.note).toBe('Ready for your review.');
  });

  it('lists interview requests with how long they have waited', () => {
    const v = buildToday(
      [
        app('i1', 'interview_requested', '2026-12-17T12:00:00Z'),
        app('i2', 'interview_requested', '2026-12-19T01:00:00Z'),
        app('i3', 'interview_requested', '2026-12-18T11:00:00Z'),
      ],
      NOW,
    );
    expect(v.interviews.entries.map((e) => e.id)).toEqual(['i1', 'i3', 'i2']);
    expect(v.interviews.entries[0]?.note).toContain('2 days ago');
    expect(v.interviews.entries[1]?.note).toContain('1 day ago');
    expect(v.interviews.entries[2]?.note).toContain('today');
  });

  it('flags follow-ups only for submitted or acknowledged applications quiet long enough', () => {
    const old = '2026-12-01T12:00:00Z';
    const edge = new Date(NOW.getTime() - FOLLOW_UP_AFTER_DAYS * 86_400_000).toISOString();
    const fresh = '2026-12-17T12:00:00Z';
    const v = buildToday(
      [
        app('s-old', 'submitted', old),
        app('ack-edge', 'acknowledged', edge),
        app('s-fresh', 'submitted', fresh),
        app('rej', 'rejected', old),
        app('iv', 'interviewing', old),
      ],
      NOW,
    );
    expect(v.followUps.entries.map((e) => e.id)).toEqual(['s-old', 'ack-edge']);
  });

  it('caps a section and reports how many more there are', () => {
    const many = Array.from({ length: SECTION_CAP + 3 }, (_, i) =>
      app(
        `r${String(i).padStart(2, '0')}`,
        'awaiting_review',
        `2026-12-1${String(i % 9)}T00:00:00Z`,
      ),
    );
    const v = buildToday(many, NOW);
    expect(v.oneTap.entries).toHaveLength(SECTION_CAP);
    expect(v.oneTap.more).toBe(3);
  });

  it('treats a bad date as zero days instead of throwing', () => {
    expect(daysSince('not a date', NOW)).toBe(0);
    expect(daysSince('2026-12-20T00:00:00Z', NOW)).toBe(0);
  });
});
