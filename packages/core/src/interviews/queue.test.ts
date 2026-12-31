import { describe, expect, it } from 'vitest';
import { bucketOf, reminderFor, type QueueItemFacts } from './queue.js';

describe('queue buckets and reminders', () => {
  const base: QueueItemFacts = {
    scheduledAt: null,
    interviewEnded: false,
    thankYouSent: false,
    replyBy: null,
    hasSchedulingLink: true,
  };
  it('buckets', () => {
    expect(bucketOf(base)).toBe('ready_to_schedule');
    expect(bucketOf({ ...base, scheduledAt: '2026-12-20T15:00:00Z' })).toBe('upcoming');
    expect(bucketOf({ ...base, scheduledAt: '2026-12-20T15:00:00Z', interviewEnded: true })).toBe(
      'follow_up',
    );
    expect(
      bucketOf({
        ...base,
        scheduledAt: '2026-12-20T15:00:00Z',
        interviewEnded: true,
        thankYouSent: true,
      }),
    ).toBe('upcoming');
  });
  it('T-847 AC 3: a cancelled item raises no reminder', () => {
    const now = new Date('2026-12-18T12:00:00Z');
    expect(reminderFor({ ...base, replyBy: '2026-12-19' }, now)).not.toBeNull();
    expect(reminderFor({ ...base, replyBy: '2026-12-19', cancelled: true }, now)).toBeNull();
    const soon = { ...base, scheduledAt: '2026-12-18T20:00:00Z' };
    expect(reminderFor(soon, now)).not.toBeNull();
    expect(reminderFor({ ...soon, cancelled: true }, now)).toBeNull();
  });
  it('reminders', () => {
    const now = new Date('2026-12-18T12:00:00Z');
    expect(reminderFor({ ...base, replyBy: '2026-12-19' }, now)).toEqual({
      kind: 'reply_soon',
      hours: 35,
    });
    expect(reminderFor({ ...base, replyBy: '2026-12-25' }, now)).toBeNull();
    expect(reminderFor({ ...base, replyBy: '2026-12-16' }, now)).toEqual({
      kind: 'reply_overdue',
      days: 1,
    });
    // T-847 AC 2: the day ends where the person is. 2026-12-18 in Los Angeles ends 07:59:59Z on the 19th.
    const la = 'America/Los_Angeles';
    const evening = new Date('2026-12-19T03:00:00Z'); // 19:00 on the 18th in Los Angeles
    expect(reminderFor({ ...base, replyBy: '2026-12-18', timeZone: la }, evening)).toEqual({
      kind: 'reply_soon',
      hours: 4,
    });
    expect(reminderFor({ ...base, replyBy: '2026-12-18' }, evening)).toEqual({
      kind: 'reply_overdue',
      days: 1,
    });
    expect(
      reminderFor(
        { ...base, replyBy: '2026-12-18', timeZone: la },
        new Date('2026-12-19T08:00:00Z'),
      ),
    ).toEqual({ kind: 'reply_overdue', days: 1 });
    expect(reminderFor({ ...base, scheduledAt: '2026-12-19T09:00:00Z' }, now)).toEqual({
      kind: 'interview_soon',
      hours: 21,
    });
    expect(reminderFor({ ...base, scheduledAt: '2026-12-30T09:00:00Z' }, now)).toBeNull();
    expect(
      reminderFor({ ...base, scheduledAt: '2026-12-17T09:00:00Z', interviewEnded: true }, now),
    ).toEqual({ kind: 'send_thank_you' });
  });
});
