import { describe, expect, it } from 'vitest';
import { fitBandOf, responseOfState, type OutcomeFact } from './facts.js';
import {
  buildNarrative,
  buildValidatedNarrative,
  computeStats,
  validateNarrative,
} from './narrative.js';
import { MIN_SAMPLE, recommend, showable } from './rules.js';
import { betaCdf, betaQuantile, probBetter, rateOf } from './stats.js';

let seq = 0;
function fact(over: Partial<OutcomeFact> & { positive?: boolean }): OutcomeFact {
  const { positive, ...rest } = over;
  seq += 1;
  return {
    applicationId: `a${seq}`,
    lane: 'one_tap',
    fitBand: '70-80',
    source: 'greenhouse',
    postingAgeDays: 5,
    coverLetter: false,
    resumeVariantId: null,
    response: positive ? 'positive' : 'none',
    timeToResponseH: null,
    ...rest,
  };
}
/** `n` facts of which `k` are positive. */
const group = (n: number, k: number, over: Partial<OutcomeFact> = {}): OutcomeFact[] =>
  Array.from({ length: n }, (_, i) => fact({ ...over, positive: i < k }));

describe('beta statistics', () => {
  it('matches closed forms', () => {
    expect(betaCdf(0.5, 2, 3)).toBeCloseTo(0.6875, 10);
    expect(betaCdf(0.3, 1, 1)).toBeCloseTo(0.3, 10);
    expect(betaQuantile(0.05, 1, 1)).toBeCloseTo(0.05, 8);
    expect(betaQuantile(betaCdf(0.37, 4, 9), 4, 9)).toBeCloseTo(0.37, 8);
  });
  it('a rate is the posterior mean with a credible interval', () => {
    const none = rateOf(0, 0);
    expect(none.mean).toBeCloseTo(0.5, 12);
    expect(none.lo).toBeCloseTo(0.05, 8);
    expect(none.hi).toBeCloseTo(0.95, 8);
    const r = rateOf(8, 20);
    expect(r.mean).toBeCloseTo(9 / 22, 12);
    expect(r.lo).toBeLessThan(r.mean);
    expect(r.hi).toBeGreaterThan(r.mean);
    expect(rateOf(80, 200).hi - rateOf(80, 200).lo).toBeLessThan(r.hi - r.lo);
    expect(() => rateOf(3, 2)).toThrow(RangeError);
    expect(() => rateOf(1.5, 4)).toThrow(RangeError);
  });
  it('compares two rates', () => {
    expect(probBetter({ k: 0, n: 0 }, { k: 0, n: 0 })).toBeCloseTo(0.5, 3);
    expect(probBetter({ k: 1, n: 1 }, { k: 0, n: 0 })).toBeCloseTo(2 / 3, 3);
    expect(probBetter({ k: 40, n: 100 }, { k: 10, n: 100 })).toBeGreaterThan(0.999);
    const p = probBetter({ k: 12, n: 40 }, { k: 9, n: 40 });
    expect(p + probBetter({ k: 9, n: 40 }, { k: 12, n: 40 })).toBeCloseTo(1, 3);
  });
});

describe('facts', () => {
  it('bands fit scores and classifies states', () => {
    expect(['59.9', '60', '69', '70', '79.9', '80'].map((s) => fitBandOf(Number(s)))).toEqual([
      '<60',
      '60-70',
      '60-70',
      '70-80',
      '70-80',
      '80+',
    ]);
    expect(fitBandOf(null)).toBe('unknown');
    expect(responseOfState('interviewing')).toBe('positive');
    expect(responseOfState('rejected')).toBe('rejected');
    expect(responseOfState('ghosted')).toBe('none');
    expect(responseOfState('submitted')).toBe('pending');
    expect(responseOfState('withdrawn')).toBeNull();
  });
});

describe('recommendation rules (AC 1: minimum sample)', () => {
  const strong = [
    ...group(MIN_SAMPLE, 10, { fitBand: '80+' }),
    ...group(MIN_SAMPLE, 1, { fitBand: '<60' }),
  ];
  it('recommends a fit threshold when both sides have the minimum sample and a clear lift', () => {
    const recs = recommend(strong);
    const fit = recs.find((r) => r.ruleKey === 'raise_fit_threshold');
    expect(fit?.action).toEqual({ kind: 'set_min_fit', value: 60 });
    expect(fit?.better.n).toBe(MIN_SAMPLE);
    expect(fit && showable(fit)).toBe(true);
  });
  it('says nothing when either side is one short of the minimum', () => {
    const short = [
      ...group(MIN_SAMPLE - 1, 10, { fitBand: '80+' }),
      ...group(MIN_SAMPLE, 1, { fitBand: '<60' }),
    ];
    expect(recommend(short)).toEqual([]);
    const shortOther = [
      ...group(MIN_SAMPLE, 10, { fitBand: '80+' }),
      ...group(MIN_SAMPLE - 1, 1, { fitBand: '<60' }),
    ];
    expect(recommend(shortOther)).toEqual([]);
  });
  it('says nothing when the difference is not clear', () => {
    expect(
      recommend([...group(40, 8, { fitBand: '80+' }), ...group(40, 7, { fitBand: '<60' })]),
    ).toEqual([]);
  });
  it('ignores pending applications', () => {
    const pending = Array.from({ length: 200 }, () =>
      fact({ response: 'pending', fitBand: '<60' }),
    );
    expect(recommend([...group(MIN_SAMPLE, 10, { fitBand: '80+' }), ...pending])).toEqual([]);
  });
  it('covers cover letters and early applications', () => {
    const cover = recommend([
      ...group(25, 12, { coverLetter: true }),
      ...group(25, 2, { coverLetter: false }),
    ]);
    expect(cover.map((r) => r.ruleKey)).toContain('cover_letter');
    const early = recommend([
      ...group(25, 12, { postingAgeDays: 1 }),
      ...group(25, 2, { postingAgeDays: 10 }),
    ]);
    expect(early.find((r) => r.ruleKey === 'apply_early')?.action).toEqual({
      kind: 'apply_early',
      maxPostingAgeDays: 3,
    });
  });
  it('is deterministic', () => {
    expect(recommend(strong)).toEqual(recommend(strong));
  });
});

describe('weekly narrative (AC 2: numbers come from the stats)', () => {
  const facts = [
    ...group(MIN_SAMPLE, 10, { fitBand: '80+' }),
    ...group(MIN_SAMPLE, 1, { fitBand: '<60' }),
    ...Array.from({ length: 4 }, () => fact({ response: 'pending' })),
  ];
  it('matches the golden text', () => {
    const { narrative } = buildValidatedNarrative(facts);
    expect(narrative).toMatchSnapshot();
  });
  it('accepts its own numbers and rejects an invented one', () => {
    const stats = computeStats(facts);
    expect(validateNarrative(buildNarrative(stats), stats)).toEqual({ ok: true, unknown: [] });
    const bad = `${buildNarrative(stats)} Your interview rate tripled to 97%.`;
    const check = validateNarrative(bad, stats);
    expect(check.ok).toBe(false);
    expect(check.unknown).toEqual(['97']);
    expect(validateNarrative('You applied to 1,234 jobs.', stats).unknown).toEqual(['1234']);
  });
  it('handles nothing resolved and no recommendation', () => {
    const empty = computeStats([fact({ response: 'pending' })]);
    expect(buildNarrative(empty)).toContain('nothing to compare');
    const quiet = computeStats(group(10, 3));
    expect(buildNarrative(quiet)).toContain('No recommendation yet');
    expect(validateNarrative(buildNarrative(quiet), quiet).ok).toBe(true);
  });
  it('every generated narrative passes its own validator', () => {
    let s = 7;
    const rnd = () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296;
    for (let i = 0; i < 40; i += 1) {
      const fs = Array.from({ length: Math.floor(rnd() * 120) }, () =>
        fact({
          fitBand:
            (['<60', '60-70', '70-80', '80+', 'unknown'] as const)[Math.floor(rnd() * 5)] ??
            'unknown',
          coverLetter: rnd() < 0.5,
          postingAgeDays: Math.floor(rnd() * 20),
          response:
            (['positive', 'none', 'rejected', 'pending'] as const)[Math.floor(rnd() * 4)] ?? 'none',
        }),
      );
      expect(() => buildValidatedNarrative(fs)).not.toThrow();
    }
  });
});
