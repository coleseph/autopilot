import { COUNT_STOP } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { QUESTIONS, reply, showCount, type Line, type Situation } from './replies.js';

const COUNTS = [0, 1, 2, 412, COUNT_STOP] as const;

function situations(n: number): Situation[] {
  const out: Situation[] = [
    { is: 'counted', fits: n, depends: 0, settled: null, questions: 0, previous: null },
    { is: 'counted', fits: n, depends: n, settled: n, questions: 2, previous: null },
    { is: 'counted', fits: n, depends: n, settled: null, questions: 0, previous: null },
    { is: 'counted', fits: 0, depends: n, settled: null, questions: 0, previous: null },
    { is: 'counted', fits: n, depends: n + 1, settled: n, questions: 1, previous: null },
    { is: 'counted', fits: n, depends: 0, settled: null, questions: 0, previous: 533 },
    { is: 'counted', fits: n, depends: 0, settled: null, questions: 0, previous: 0 },
    { is: 'counted', fits: n, depends: 0, settled: null, questions: 0, previous: n },
    { is: 'widen', kind: 'add_remote', adds: n },
    { is: 'widen', kind: 'add_hybrid', adds: n, place: 'Austin' },
    { is: 'widen', kind: 'add_onsite', adds: n, place: 'Austin' },
    { is: 'widen', kind: 'wider_radius', adds: n, place: 'Austin', radiusKm: 100 },
    { is: 'widen', kind: 'lower_pay', adds: n, yearly: 135_000 },
    { is: 'widen', kind: 'similar_titles', adds: n, title: 'Platform Engineer' },
  ];
  for (const fact of ['needsSponsorship', 'usPerson', 'clearance'] as const) {
    out.push({ is: 'question', fact, n });
  }
  return out;
}

const PLAIN: Situation[] = [
  { is: 'ask_titles' },
  { is: 'ask_where' },
  { is: 'which_title' },
  { is: 'unknown_place' },
  { is: 'which_place', name: 'Springfield' },
  { is: 'question', fact: 'level' },
  { is: 'question', fact: 'lowestPay' },
  { is: 'question', fact: 'workType' },
  { is: 'rules_only' },
  { is: 'left_out', unsure: false },
  { is: 'left_out', unsure: true },
  { is: 'limit', of: 'counts' },
  { is: 'limit', of: 'jobs' },
  { is: 'cleared' },
];

const everything = (): Situation[] => [...PLAIN, ...COUNTS.flatMap(situations)];

const digitsOf = (text: string): string[] => text.match(/\d[\d,]*\+?/gu) ?? [];

describe('T-864 AC 5: every reply comes from a template whose numbers are inputs', () => {
  it('prints counts with a thousands separator and "10,000+" when stopped', () => {
    expect(showCount(1234)).toBe('1,234');
    expect(showCount(COUNT_STOP)).toBe('10,000+');
    expect(showCount(50_000)).toBe('10,000+');
    expect(showCount(0)).toBe('0');
  });

  it('uses depends_some when a stopped number is on either side (T-864 AC 3)', () => {
    for (const [depends, settled] of [
      [10_000, 10_000],
      [12_000, 10_000],
    ] as const) {
      const lines = reply({
        is: 'counted',
        fits: 20,
        depends,
        settled,
        questions: 1,
        previous: null,
      });
      expect(lines.map((l) => l.id)).toContain('depends_some');
      expect(lines.map((l) => l.id)).not.toContain('depends_all');
    }
  });

  it('the text of the example from the design', () => {
    const lines = reply({
      is: 'counted',
      fits: 412,
      depends: 236,
      settled: 236,
      questions: 2,
      previous: null,
    });
    expect(lines.map((l) => [l.id, l.text])).toEqual([
      ['count', '412 jobs fit that.'],
      ['depends_all', 'Another 236 depend on two answers.'],
    ]);
    expect(
      reply({
        is: 'counted',
        fits: 598,
        depends: 0,
        settled: null,
        questions: 0,
        previous: 533,
      }).map((l) => l.text),
    ).toEqual(['598 fit you now, up from 533.']);
    expect(
      reply({
        is: 'counted',
        fits: 380,
        depends: 0,
        settled: null,
        questions: 0,
        previous: 412,
      }).map((l) => l.text),
    ).toEqual(['380 fit you now, down from 412.', 'That rules out some jobs that fitted before.']);
    expect(
      reply({
        is: 'counted',
        fits: 412,
        depends: 300,
        settled: 236,
        questions: 2,
        previous: null,
      }).map((l) => l.text),
    ).toEqual([
      '412 jobs fit that.',
      "Another 300 depend on things I don't know yet. Two answers settle 236 of them.",
    ]);
  });

  it('snapshot of every template with counts of 0, 1, 2, 412 and stopped', () => {
    const all = everything().flatMap((s) => reply(s).map((l) => `${l.id}: ${l.text}`));
    expect([...new Set(all)].sort()).toMatchSnapshot();
  });

  it('every number in a line is one of the inputs', () => {
    for (const s of everything()) {
      const allowed = new Set<string>();
      for (const v of Object.values(s)) {
        if (typeof v === 'number') {
          allowed.add(showCount(v));
          allowed.add(String(v));
          allowed.add(v.toLocaleString('en-US'));
        }
      }
      if (s.is === 'counted' && s.depends > 0) allowed.add(showCount(s.depends));
      for (const l of reply(s)) {
        for (const d of digitsOf(l.text)) {
          if (d === '10,000') continue; // the fixed "Still more than 10,000."
          expect(allowed.has(d.replace(/[.,]+$/u, '')) || allowed.has(d), `${l.id}: ${d}`).toBe(
            true,
          );
        }
      }
    }
  });

  it('no line outside widen_* claims that an answer adds, opens or unlocks jobs', () => {
    const banned = /unlock|would add|more jobs if|opens? up|adds? \d/iu;
    for (const s of everything()) {
      for (const l of reply(s)) {
        if (l.id.startsWith('widen_')) {
          expect(l.text).toMatch(/would add/u);
        } else {
          expect(l.text, l.id).not.toMatch(banned);
        }
      }
    }
  });

  it('uses singular forms for one job and one question', () => {
    const text = (s: Situation): string =>
      reply(s)
        .map((l: Line) => l.text)
        .join(' ');
    expect(
      text({ is: 'counted', fits: 1, depends: 0, settled: null, questions: 0, previous: null }),
    ).toMatch(/^1 job fits that\./u);
    expect(
      text({ is: 'counted', fits: 5, depends: 1, settled: 1, questions: 1, previous: null }),
    ).toContain('Another 1 depends on one answer.');
    expect(text({ is: 'question', fact: 'usPerson', n: 1 })).toBe(
      '1 of these jobs is open only to US citizens or permanent residents. Are you one?',
    );
  });

  it('asks the eligibility questions the way the design words them', () => {
    expect(reply({ is: 'question', fact: 'needsSponsorship', n: 65 })[0]?.text).toBe(
      "Do you need a visa sponsor for a US job, now or later? 65 of these jobs say they don't sponsor.",
    );
    expect(reply({ is: 'question', fact: 'clearance', n: 25 })[0]?.text).toBe(
      '25 of these jobs need a security clearance. Do you hold one now?',
    );
  });

  it('every question maps to a template, and its tapped answers set valid values', () => {
    expect(Object.keys(QUESTIONS).sort()).toEqual(
      ['clearance', 'level', 'lowestPay', 'needsSponsorship', 'usPerson', 'workType'].sort(),
    );
    expect(QUESTIONS.level.answers.map((a) => a.value)).toEqual([
      'junior',
      'mid',
      'senior',
      'staff',
      'manager',
      'director',
    ]);
    expect(QUESTIONS.lowestPay.answers).toEqual([]);
  });
});
