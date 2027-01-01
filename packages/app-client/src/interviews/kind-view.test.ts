import { describe, expect, it } from 'vitest';
import type { InterviewItem } from '@autopilot/contracts';
import { KIND_CHOICES, daysLeftOf, kindViewOf } from './kind-view.js';

const NOW = new Date('2026-12-30T12:00:00Z');
const item = (over: Partial<InterviewItem>): InterviewItem => ({
  id: '60000000-0000-4000-8000-000000000001',
  applicationId: null,
  schedulingUrl: null,
  provider: null,
  senderVerified: true,
  replyBy: null,
  scheduledAt: null,
  thankYouSentAt: null,
  status: 'to_schedule',
  createdAt: '2026-12-20T09:00:00.000Z',
  timeZone: null,
  ...over,
});

describe('T-845 kind view', () => {
  it('has no view until a kind is known, and offers every kind to choose', () => {
    expect(kindViewOf(item({}), NOW)).toBeNull();
    expect(KIND_CHOICES).toHaveLength(12);
  });

  it('T-845 AC 1: fits the plan to the days left (1, 3 or 7)', () => {
    const at = (days: number) =>
      kindViewOf(
        item({
          kind: 'coding',
          kindSource: 'suggested',
          scheduledAt: new Date(NOW.getTime() + days * 86_400_000).toISOString(),
        }),
        NOW,
      );
    expect(at(1)?.planTitle).toBe('Your plan for today');
    expect(at(1)?.plan.map((d) => d.day)).toEqual([1]);
    expect(at(4)?.planTitle).toBe('Your 3-day plan');
    expect(at(10)?.planTitle).toBe('Your 7-day plan');
    expect(daysLeftOf(null, NOW)).toBe(7);
    expect(daysLeftOf('2026-12-29T00:00:00Z', NOW)).toBe(0);
  });

  it('says who set the kind, and adds the rights notes for a machine-scored step', () => {
    const guessed = kindViewOf(item({ kind: 'one_way_video', kindSource: 'suggested' }), NOW);
    expect(guessed?.sourceNote).toMatch(/guessed/);
    expect(guessed?.machine).toBe(true);
    expect(guessed?.notes.join(' ')).toMatch(/extra time/);
    expect(guessed?.notes.join(' ')).toMatch(/never answers an assessment or an interview/);
    const chosen = kindViewOf(item({ kind: 'panel', kindSource: 'chosen' }), NOW);
    expect(chosen?.sourceNote).toBe('You chose this kind.');
    expect(chosen?.machine).toBe(false);
    expect(chosen?.notes).toHaveLength(1);
  });
});
