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
  it("names the reply-by day in the person's zone (T-847 AC 2)", () => {
    const la = 'America/Los_Angeles';
    // The last second of 18 December in Los Angeles is 07:59:59 UTC on the 19th.
    expect(
      factsOf({ ...base, replyBy: '2026-12-19T07:59:59.000Z', timeZone: la }, now),
    ).toMatchObject({
      replyBy: '2026-12-18',
      timeZone: la,
    });
    // A row saved before T-847 ends at 23:59:59 UTC and names its day as it always did.
    expect(
      factsOf({ ...base, replyBy: '2026-12-22T23:59:59.000Z', timeZone: la }, now).replyBy,
    ).toBe('2026-12-22');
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

describe('prep view wording, every case', () => {
  it('words each reminder and each pack status', () => {
    expect(reminderText({ kind: 'reply_overdue', days: 1 } as never)).toBe(
      'Reply overdue by 1 day',
    );
    expect(reminderText({ kind: 'reply_overdue', days: 3 } as never)).toBe(
      'Reply overdue by 3 days',
    );
    expect(reminderText({ kind: 'reply_soon', hours: 5 } as never)).toContain('5 hours');
    expect(reminderText({ kind: 'interview_soon', hours: 2 } as never)).toContain('2 hours');
    expect(reminderText({ kind: 'send_thank_you' } as never)).toContain('thank-you');
    const text = (status: string, storiesOutcome?: string) =>
      statusText({ status, storiesOutcome } as never);
    expect(text('needs_link')).toContain('Link this interview');
    expect(text('none')).toContain('being put together');
    expect(text('building')).toContain('rebuilt');
    expect(text('failed')).toContain('could not build');
    expect(text('partial', 'over_budget')).toContain('AI budget');
    expect(text('partial')).toContain('Part of this pack');
    expect(text('ready')).toBeNull();
  });
  it('words the gaps with and without a known question or story', () => {
    const none = () => undefined;
    expect(
      gapText({ kind: 'requirement_unmet', requirementId: 'r1', term: 'Go' }, none, none),
    ).toContain('asks for Go');
    expect(gapText({ kind: 'question_unanswered', questionId: 'q' }, none, none)).toContain(
      'a likely question',
    );
    expect(gapText({ kind: 'no_result', storyId: 's' }, none, none)).toContain('A story');
    expect(gapText({ kind: 'no_citable_facts' }, none, none)).toContain('no verified facts');
  });
});
