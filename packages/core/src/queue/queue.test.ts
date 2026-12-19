import { describe, expect, it } from 'vitest';
import { HARD_DAILY_CEILING } from '../profiles/limits.js';
import { BOARD_DAILY_LIMIT, capDecision } from './caps.js';
import {
  QUEUE_MAX_PER_COMPANY,
  effectiveThreshold,
  rankQueue,
  type QueueCandidate,
} from './rank.js';

const usage = (u: number, p: number, board = 0, week = 0) => ({
  user: { day: u, week: Math.max(u, week) },
  profile: { day: p, week: Math.max(p, week) },
  boardDay: board,
});
const caps = { dailyCap: 10, weeklyCap: 50 };

describe('capDecision (T-311, AB-01)', () => {
  it('allows below every cap and reports what is left after this one', () => {
    expect(capDecision(caps, usage(3, 3))).toEqual({ ok: true, remaining: { day: 6, week: 46 } });
  });
  it('stops at the profile daily cap', () => {
    expect(capDecision(caps, usage(10, 10))).toEqual({ ok: false, reason: 'daily_cap' });
  });
  it('stops at the per-user hard ceiling whatever the profile allows', () => {
    // Another profile used up the user's day: this profile has used none of its own cap.
    expect(capDecision({ dailyCap: 25, weeklyCap: 100 }, usage(HARD_DAILY_CEILING, 0))).toEqual({
      ok: false,
      reason: 'daily_cap',
    });
  });
  it('stops at the weekly cap', () => {
    expect(capDecision(caps, usage(0, 0, 0, 50))).toEqual({ ok: false, reason: 'weekly_cap' });
  });
  it('stops at the per-board daily limit', () => {
    expect(capDecision(caps, usage(1, 1, BOARD_DAILY_LIMIT))).toEqual({
      ok: false,
      reason: 'board_daily_limit',
    });
  });
  it('lets a plan only lower the ceilings', () => {
    expect(capDecision(caps, usage(2, 0), { hardDaily: 2, hardWeekly: 100 }).ok).toBe(false);
    expect(capDecision(caps, usage(25, 0), { hardDaily: 500, hardWeekly: 500 }).ok).toBe(false);
  });
});

const cand = (n: number, over: Partial<QueueCandidate> = {}): QueueCandidate => ({
  matchId: `m${String(n)}`,
  jobId: `j${String(n).padStart(3, '0')}`,
  companyKey: `id:c${String(n)}`,
  fit: 80,
  daysSincePosting: 1,
  lane: 'one_tap',
  companyCoolingDown: false,
  ...over,
});

describe('rankQueue (T-311)', () => {
  it('orders by strength, so a fresher posting beats a stale one at equal fit', () => {
    const q = rankQueue([cand(1, { daysSincePosting: 25 }), cand(2, { daysSincePosting: 1 })], {
      fitThreshold: 70,
      limit: 10,
    });
    expect(q.items.map((i) => i.matchId)).toEqual(['m2', 'm1']);
    expect(q.items[0]?.strength.factors).toEqual({
      fit: 0.8,
      materials: 0.8,
      timing: 1,
      warmPath: 1,
    });
  });

  it('holds jobs below the threshold, never below the floor of 50', () => {
    expect(effectiveThreshold(20)).toBe(50);
    const q = rankQueue([cand(1, { fit: 49 }), cand(2, { fit: 69 }), cand(3, { fit: 70 })], {
      fitThreshold: 20,
      limit: 10,
    });
    expect(q.items.map((i) => i.matchId)).toEqual(['m3', 'm2']);
    expect(q.held).toEqual([{ matchId: 'm1', reason: 'below_threshold' }]);
  });

  it('holds companies in cooldown and jobs with no lane', () => {
    const q = rankQueue([cand(1, { companyCoolingDown: true }), cand(2, { lane: null })], {
      fitThreshold: 70,
      limit: 10,
    });
    expect(q.items).toEqual([]);
    expect(q.held).toEqual([
      { matchId: 'm1', reason: 'company_cooldown' },
      { matchId: 'm2', reason: 'no_lane' },
    ]);
  });

  it(`shows at most ${String(QUEUE_MAX_PER_COMPANY)} jobs per company`, () => {
    const same = [1, 2, 3, 4].map((n) => cand(n, { companyKey: 'id:acme', fit: 90 - n }));
    const q = rankQueue([...same, cand(9)], { fitThreshold: 70, limit: 10 });
    expect(q.items.map((i) => i.matchId)).toEqual(['m1', 'm2', 'm9']);
    expect(q.held).toEqual([
      { matchId: 'm3', reason: 'company_diversity' },
      { matchId: 'm4', reason: 'company_diversity' },
    ]);
  });

  it('is deterministic on ties and respects the limit', () => {
    const q = rankQueue([cand(3), cand(1), cand(2)], { fitThreshold: 70, limit: 2 });
    expect(q.items.map((i) => i.jobId)).toEqual(['j001', 'j002']);
  });
});
