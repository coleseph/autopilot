import { describe, expect, it } from 'vitest';
import {
  CHECK_IN_MAX_DAYS,
  CHECK_IN_MIN_DAYS,
  MAX_FOLLOW_UPS,
  selectFollowUps,
  type InterviewInput,
  type SilentApplicationInput,
} from '../select.js';

const now = new Date('2026-12-19T12:00:00Z');
const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);

const interview = (
  id: string,
  days: number,
  over: Partial<InterviewInput> = {},
): InterviewInput => ({
  itemId: id,
  companyId: `co-${id}`,
  companyName: 'Acme',
  jobTitle: 'Backend Engineer',
  scheduledAt: ago(days),
  thankYouSentAt: null,
  status: 'scheduled',
  ...over,
});
const app = (
  id: string,
  days: number,
  over: Partial<SilentApplicationInput> = {},
): SilentApplicationInput => ({
  applicationId: id,
  companyId: `co-${id}`,
  companyName: 'Globex',
  jobTitle: 'Platform Engineer',
  submittedAt: ago(days),
  state: 'submitted',
  followedUp: false,
  ...over,
});

describe('selectFollowUps', () => {
  it('thanks for an interview in the last three days, and only then', () => {
    const t = selectFollowUps(
      [interview('a', 0.5), interview('b', 2), interview('c', 3.5), interview('d', -1)],
      [],
      now,
    );
    expect(t.map((x) => x.subjectId)).toEqual(['a', 'b']);
    expect(t.every((x) => x.kind === 'thank_you')).toBe(true);
  });

  it('skips an interview that was thanked, is not scheduled, or has no time', () => {
    expect(
      selectFollowUps(
        [
          interview('a', 1, { thankYouSentAt: ago(0.5) }),
          interview('b', 1, { status: 'to_schedule' }),
          interview('c', 1, { status: 'dismissed' }),
          interview('d', 1, { status: 'done' }),
          interview('e', 1, { scheduledAt: null }),
        ],
        [],
        now,
      ),
    ).toEqual([]);
  });

  it('checks in once on a silent application between 10 and 45 days', () => {
    const t = selectFollowUps(
      [],
      [
        app('a', CHECK_IN_MIN_DAYS - 1),
        app('b', CHECK_IN_MIN_DAYS),
        app('c', 30),
        app('d', CHECK_IN_MAX_DAYS),
        app('e', CHECK_IN_MAX_DAYS + 1),
        app('f', 20, { followedUp: true }),
        app('g', 20, { state: 'interviewing' }),
        app('h', 20, { state: 'rejected' }),
        app('i', 20, { state: 'acknowledged' }),
      ],
      now,
    );
    // Oldest first.
    expect(t.map((x) => x.subjectId)).toEqual(['d', 'c', 'i', 'b']);
  });

  it('puts thank-yous before check-ins and stops at the action budget', () => {
    const t = selectFollowUps(
      [interview('a', 1), interview('b', 2)],
      [app('c', 12), app('d', 13), app('e', 14), app('f', 15)],
      now,
    );
    expect(t).toHaveLength(MAX_FOLLOW_UPS);
    expect(t.map((x) => x.kind)).toEqual([
      'thank_you',
      'thank_you',
      'check_in',
      'check_in',
      'check_in',
    ]);
    expect(t.slice(2).map((x) => x.subjectId)).toEqual(['f', 'e', 'd']);
  });

  it('is deterministic whatever order the input arrives in', () => {
    const a = [app('x', 20), app('y', 20), app('z', 20)];
    const one = selectFollowUps([], a, now).map((t) => t.subjectId);
    const two = selectFollowUps([], [...a].reverse(), now).map((t) => t.subjectId);
    expect(two).toEqual(one);
  });
});
