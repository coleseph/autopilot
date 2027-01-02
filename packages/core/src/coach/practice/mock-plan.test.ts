import { describe, expect, it } from 'vitest';
import {
  followUpAllowed,
  MOCK_LIMITS,
  MOCK_MINUTES,
  planMock,
  type MockCandidate,
  type MockPlan,
} from './mock-plan.js';

const kinds = ['behavioral', 'role', 'motivation'] as const;
const pool = (n: number, over: Partial<MockCandidate> = {}): MockCandidate[] =>
  Array.from({ length: n }, (_, i) => ({
    key: `pack:q${String(i).padStart(2, '0')}`,
    kind: kinds[i % 3] ?? 'role',
    due: false,
    practised: false,
    ...over,
  }));
const plan = (r: ReturnType<typeof planMock>): MockPlan => {
  if (typeof r === 'string') throw new Error(r);
  return r;
};

describe('the plan of a full practice interview (T-848 D2)', () => {
  it('has the questions, follow-ups and turns of the table for 15, 30 and 45 minutes', () => {
    for (const m of MOCK_MINUTES) {
      const p = plan(
        planMock({ kind: 'hiring_manager', minutes: m, candidates: pool(20), seed: 's' }),
      );
      expect(p.keys).toHaveLength(MOCK_LIMITS[m].questions);
      expect(p.followUps).toBe(MOCK_LIMITS[m].followUps);
      expect(p.turns).toBe(MOCK_LIMITS[m].turns);
      expect(new Set(p.keys).size).toBe(p.keys.length);
    }
  });

  it('is the same for the same input and seed, and opens with a motivation question', () => {
    const input = { kind: 'onsite', minutes: 30, candidates: pool(20), seed: 'a' } as const;
    const a = plan(planMock(input));
    expect(plan(planMock(input))).toEqual(a);
    const first = input.candidates.find((c) => c.key === a.keys[0]);
    expect(first?.kind).toBe('motivation');
    expect(plan(planMock({ ...input, seed: 'b' })).keys).not.toEqual(a.keys);
  });

  it('puts due questions first, then ones never practised, and mixes the kinds', () => {
    const c = [
      ...pool(9, { practised: true }),
      ...pool(9).map((q) => ({ ...q, key: `req:${q.key.slice(5)}` })),
    ];
    const due: MockCandidate = { key: 'pack:due-one', kind: 'role', due: true, practised: true };
    const p = plan(
      planMock({ kind: 'technical', minutes: 15, candidates: [due, ...c.slice(2)], seed: 's' }),
    );
    expect(p.keys).toContain(due.key);
    expect(p.keys.filter((k) => k.startsWith('req:')).length).toBeGreaterThanOrEqual(2);
    const usedKinds = new Set(p.keys.map((k) => [due, ...c].find((x) => x.key === k)?.kind));
    expect(usedKinds.size).toBe(3);
  });

  it('refuses kinds with no interview here, prompt rounds, and a pool that is too small', () => {
    const base = { minutes: 30, candidates: pool(20), seed: 's' } as const;
    expect(planMock({ ...base, kind: 'online_assessment' })).toBe('no_mock_for_kind');
    expect(planMock({ ...base, kind: 'take_home' })).toBe('no_mock_for_kind');
    expect(planMock({ ...base, kind: 'coding' })).toBe('prompt_round');
    expect(planMock({ ...base, kind: 'panel', candidates: pool(5) })).toBe('too_few_questions');
    const dup = pool(3).map((c) => ({ ...c, key: 'pack:same' }));
    expect(planMock({ ...base, kind: 'panel', minutes: 15, candidates: dup })).toBe(
      'too_few_questions',
    );
  });

  it('has no follow-ups for a recorded one-way interview', () => {
    const p = plan(
      planMock({ kind: 'one_way_video', minutes: 30, candidates: pool(20), seed: 's' }),
    );
    expect(p.followUps).toBe(0);
    expect(p.turns).toBe(6);
    expect(followUpAllowed(p, { index: 0, used: 0, usedHere: 0, secondsLeft: 900 })).toBe(false);
  });

  it('allows at most two follow-ups a question, the session total, and none late on the last one', () => {
    const p = plan(
      planMock({ kind: 'recruiter_screen', minutes: 15, candidates: pool(20), seed: 's' }),
    );
    const ok = { index: 0, used: 0, usedHere: 0, secondsLeft: 600 };
    expect(followUpAllowed(p, ok)).toBe(true);
    expect(followUpAllowed(p, { ...ok, usedHere: 2 })).toBe(false);
    expect(followUpAllowed(p, { ...ok, used: 2, usedHere: 1 })).toBe(false);
    const last = { ...ok, index: 2 };
    expect(followUpAllowed(p, { ...last, secondsLeft: 119 })).toBe(false);
    expect(followUpAllowed(p, { ...last, secondsLeft: 120 })).toBe(true);
  });

  it('never goes over the turns, whatever the order of follow-ups', () => {
    for (const m of MOCK_MINUTES) {
      const p = plan(planMock({ kind: 'panel', minutes: m, candidates: pool(20), seed: 's' }));
      let used = 0;
      for (let index = 0; index < p.keys.length; index += 1)
        for (let here = 0; here < 5; here += 1)
          if (followUpAllowed(p, { index, used, usedHere: here, secondsLeft: 600 })) used += 1;
      expect(p.keys.length + used).toBeLessThanOrEqual(p.turns);
    }
  });
});
