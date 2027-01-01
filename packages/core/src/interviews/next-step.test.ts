import { describe, expect, it } from 'vitest';
import { INTERVIEW_STAGES, nextStepOf, stageOf, type StageFacts } from './next-step.js';

const base: StageFacts = {
  linked: true,
  cancelled: false,
  scheduledAt: null,
  interviewEnded: false,
  thankYouSent: false,
};

describe('T-847 AC 4: one next step for each stage from invitation to offer', () => {
  it('names the stage of an item from its facts', () => {
    expect(stageOf({ ...base, linked: false })).toBe('unlinked');
    expect(stageOf(base)).toBe('to_schedule');
    expect(stageOf({ ...base, scheduledAt: '2026-12-30T17:00:00Z' })).toBe('scheduled');
    expect(stageOf({ ...base, scheduledAt: '2026-12-30T17:00:00Z', interviewEnded: true })).toBe(
      'needs_thank_you',
    );
    expect(
      stageOf({
        ...base,
        scheduledAt: '2026-12-30T17:00:00Z',
        interviewEnded: true,
        thankYouSent: true,
      }),
    ).toBe('waiting');
    // A cancelled event outranks everything else, linked or not.
    expect(stageOf({ ...base, linked: false, cancelled: true })).toBe('cancelled');
  });

  it('has exactly one next step per stage, each with a label and a target', () => {
    const table = INTERVIEW_STAGES.map((s) => [s, nextStepOf(s)] as const);
    expect(table).toEqual([
      ['unlinked', { label: 'Say which application this is', target: 'link' }],
      ['to_schedule', { label: 'Pick a time', target: 'schedule' }],
      ['scheduled', { label: 'Prepare for the interview', target: 'prep' }],
      ['needs_thank_you', { label: 'Send a thank-you note', target: 'thank_you' }],
      ['waiting', { label: 'Practice while you wait to hear back', target: 'practice' }],
      ['cancelled', { label: 'Check your email for a new time', target: 'none' }],
    ]);
  });
});
