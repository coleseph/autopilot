import type { InterviewItem } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { factsOf, reminderText, toIso } from './interviews-view.js';

const base: InterviewItem = {
  id: '60000000-0000-4000-8000-000000000001',
  applicationId: null,
  schedulingUrl: null,
  provider: null,
  senderVerified: true,
  replyBy: null,
  scheduledAt: null,
  thankYouSentAt: null,
  status: 'to_schedule',
  createdAt: '2026-12-15T09:00:00.000Z',
  timeZone: null,
};

describe('toIso', () => {
  it('applies the browser offset (minutes behind UTC) and rejects bad input', () => {
    expect(toIso('2026-12-30T15:00', '0')).toBe('2026-12-30T15:00:00.000Z');
    expect(toIso('2026-12-30T15:00', '300')).toBe('2026-12-30T20:00:00.000Z');
    expect(toIso('2026-12-30', '0')).toBeNull();
    expect(toIso('2026-12-30T15:00', 'x')).toBeNull();
    expect(toIso('2026-12-30T15:00', '99999')).toBeNull();
    expect(toIso('2026-13-45T25:99', '0')).toBeNull();
  });
});

describe('factsOf', () => {
  const now = new Date('2026-12-18T12:00:00Z');
  it('marks an interview ended once its time has passed', () => {
    expect(factsOf({ ...base, scheduledAt: '2026-12-17T09:00:00.000Z' }, now).interviewEnded).toBe(
      true,
    );
    expect(factsOf({ ...base, scheduledAt: '2026-12-19T09:00:00.000Z' }, now).interviewEnded).toBe(
      false,
    );
    expect(factsOf(base, now).interviewEnded).toBe(false);
  });
  it('reduces the reply-by time to a day and notes the link', () => {
    const f = factsOf(
      { ...base, replyBy: '2026-12-22T23:59:59.000Z', schedulingUrl: 'https://calendly.com/a/b' },
      now,
    );
    expect(f).toMatchObject({
      replyBy: '2026-12-22',
      hasSchedulingLink: true,
      thankYouSent: false,
    });
  });
  it('has text for every reminder', () => {
    expect(reminderText({ kind: 'reply_overdue', days: 1 })).toBe('Reply overdue by 1 day');
    expect(reminderText({ kind: 'send_thank_you' })).toMatch(/thank-you/);
  });
});
