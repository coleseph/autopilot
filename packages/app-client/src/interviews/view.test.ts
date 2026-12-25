import type { InterviewItem } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { factsOf, gapText, isStage, reminderText, statusText, tabOf, toIso } from './view.js';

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

describe('prep view', () => {
  it('falls back to the questions tab', () => {
    expect(tabOf('gaps')).toBe('gaps');
    expect(tabOf('nope')).toBe('questions');
    expect(tabOf(undefined)).toBe('questions');
  });

  it('accepts only known stages', () => {
    expect(isStage('onsite')).toBe(true);
    expect(isStage('final')).toBe(false);
  });

  it('says why a pack is not ready', () => {
    expect(statusText({ status: 'ready', storiesOutcome: 'ok' })).toBeNull();
    expect(statusText({ status: 'partial', storiesOutcome: 'over_budget' })).toMatch(/budget/);
    expect(statusText({ status: 'needs_link', storiesOutcome: null })).toMatch(/Link/);
  });

  it('writes gaps in plain language', () => {
    const q = (id: string) => (id === 'q1' ? 'Tell me about a hard bug.' : undefined);
    const s = (id: string) => (id === 's1' ? 'Latency work' : undefined);
    expect(gapText({ kind: 'requirement_unmet', requirementId: 'r', term: 'Rust' }, q, s)).toMatch(
      /asks for Rust/,
    );
    expect(gapText({ kind: 'question_unanswered', questionId: 'q1' }, q, s)).toMatch(/hard bug/);
    expect(gapText({ kind: 'no_result', storyId: 's1' }, q, s)).toMatch(/Latency work/);
  });
});
