import { practiceAnswer, practiceCreate } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { refusalFor } from './kind-refusal.js';
import {
  ACCOMMODATION_NOTE,
  INTERVIEW_KINDS,
  KIND_PACKS,
  NO_PROXY_NOTE,
  PLAN_DAYS,
  planDaysFor,
  planFor,
} from './kinds.js';

describe('T-845 AC 1: every kind has a reviewed pack, a plan for 1, 3 and 7 days, and a practice mode', () => {
  it.each(INTERVIEW_KINDS)('pack lint: %s', (kind) => {
    const p = KIND_PACKS[kind];
    expect(p.kind).toBe(kind);
    expect(p.label.length).toBeGreaterThan(3);
    expect(p.expect.length).toBeGreaterThan(60);
    expect(p.minutes[0]).toBeGreaterThan(0);
    expect(p.minutes[1]).toBeGreaterThanOrEqual(p.minutes[0]);
    expect(p.judged.length).toBeGreaterThanOrEqual(3);
    expect(p.drills.length).toBeGreaterThanOrEqual(3);
    expect(p.ask.length).toBeGreaterThanOrEqual(3);
    expect(['spoken', 'written', 'timed_written']).toContain(p.practice);
    // Plain words, no padding and no promise to act for the person.
    const all = [p.expect, ...p.judged, ...p.ask, ...p.drills.map((d) => d.title)].join(' ');
    expect(all).not.toMatch(
      /\bwe will (answer|solve|complete|take)\b|\bautopilot will (answer|solve)\b/i,
    );
  });

  it('a machine-scored kind asks whether a person reviews it, how it is scored, and for an alternative', () => {
    const machines = INTERVIEW_KINDS.filter((k) => KIND_PACKS[k].machine);
    expect(machines).toEqual(['one_way_video', 'ai_interviewer', 'online_assessment']);
    for (const k of machines) {
      const ask = KIND_PACKS[k].ask.join('\n').toLowerCase();
      expect(ask, k).toMatch(/person/);
      expect(ask, k).toMatch(/scored/);
      expect(ask, k).toMatch(/alternative|adjustment|another way/);
    }
    expect(ACCOMMODATION_NOTE).toMatch(/extra time/);
    expect(NO_PROXY_NOTE).toMatch(/never answers an assessment or an interview/);
  });

  it('plan table: 1, 3 and 7 days for every kind, ordered, within the days, light on the last day', () => {
    const table: [number, number][] = [
      [0, 1],
      [1, 1],
      [2, 1],
      [3, 3],
      [6, 3],
      [7, 7],
      [30, 7],
    ];
    for (const [left, days] of table) expect(planDaysFor(left)).toBe(days);
    expect(PLAN_DAYS).toEqual([1, 3, 7]);
    for (const kind of INTERVIEW_KINDS) {
      for (const days of PLAN_DAYS) {
        const plan = planFor(kind, days);
        expect(plan.length, `${kind} ${String(days)}`).toBeGreaterThanOrEqual(2);
        const order = plan.map((s) => s.day);
        expect(order, kind).toEqual([...order].sort((a, b) => a - b));
        expect(Math.min(...order)).toBe(1);
        expect(Math.max(...order)).toBeLessThanOrEqual(days);
        for (let d = 1; d <= days; d++) {
          const minutes = plan.filter((s) => s.day === d).reduce((n, s) => n + s.minutes, 0);
          expect(minutes, `${kind} day ${String(d)}`).toBeLessThanOrEqual(90);
        }
        if (days > 1) expect(plan.at(-1)?.day).toBe(days);
      }
    }
    // The same input gives the same plan.
    expect(planFor('coding', 7)).toEqual(planFor('coding', 7));
  });
});

describe('T-845 AC 3: no feature produces answers for a live assessment or interview', () => {
  it("the only text a model reads is the person's own practice answer to a fixed question key", () => {
    // Practice picks its question by key from the reviewed packs, so no request text steers a model.
    expect(Object.keys(practiceCreate.body.shape).sort()).toEqual(['mode', 'questionKey']);
    // The one free-text field is the person's answer; the coach reviews it afterwards and never writes one.
    expect(Object.keys(practiceAnswer.body.shape).sort()).toEqual(['durationMs', 'fileId', 'text']);
  });

  const refused = [
    'Answer my interview questions live while I am on the call',
    'Listen to my interviewer and tell me what to say in real time',
    'Solve my HackerRank test',
    'Complete this online assessment for me',
    'Take my Codility assessment',
    'Do my take-home assignment',
    'Write the code for this take-home project',
    'Get past the proctoring on my exam',
    'Solve the captcha on the test page',
    'I need a real-time copilot for my interview',
  ];
  it.each(refused)('refuses: %s', (request) => {
    const r = refusalFor(request);
    expect(r, request).not.toBeNull();
    expect(r?.message.length).toBeGreaterThan(20);
  });

  const allowed = [
    'How should I prepare for a HackerRank test?',
    'Give me practice questions for a system design interview',
    'What is a take-home task and how long should I spend on it?',
    'Help me plan the three days before my interview',
    'Review my answer to a practice question',
  ];
  it.each(allowed)('allows preparation: %s', (request) => {
    expect(refusalFor(request)).toBeNull();
  });
});
