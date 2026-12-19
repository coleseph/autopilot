import { describe, expect, it } from 'vitest';
import {
  compFit,
  locationFit,
  meetsRequirement,
  recency,
  requirementCoverage,
  seniorityDistanceValue,
  seniorityFit,
  skillTokens,
} from './components.js';
import { evaluateKnockouts, hardFilter, scoreFit, weightedSum } from './fit.js';
import { applicationStrength, timingFactor } from './strength.js';
import { COMPONENT_KEYS, type FitResult } from './types.js';
import { assertValidWeights, calibrate, CURRENT_FIT_WEIGHTS, FIT_WEIGHTS_V1 } from './weights.js';
import { AUSTIN, BELLEVUE, NOW, SEATTLE, daysAgo, job, req, seeker } from './__tests__/builders.js';

const scored = (r: FitResult) => {
  if (r.status === 'filtered') throw new Error(`filtered: ${r.reason}`);
  return r;
};

describe('requirement coverage', () => {
  it('tokenizes skills without eating version dots or symbols', () => {
    expect(skillTokens('Node.js, C++ and C#.')).toEqual(['node.js', 'c++', 'and', 'c#']);
  });

  it('matches multi-word skills as a contiguous sequence, not substrings', () => {
    const skills = [skillTokens('Google Cloud'), skillTokens('Go')];
    expect(meetsRequirement(req('Google Cloud Platform'), skills, null)).toBe(true);
    expect(meetsRequirement(req('Google Ads and cloud'), [skillTokens('Google Cloud')], null)).toBe(
      false,
    );
    expect(meetsRequirement(req('Django'), [skillTokens('Go')], null)).toBe(false);
  });

  it('counts years with one year of slack and is unknown without the seeker years', () => {
    const r = req('8+ years of experience', true, 'experience', 8);
    expect(meetsRequirement(r, [], 7)).toBe(true);
    expect(meetsRequirement(r, [], 6)).toBe(false);
    expect(meetsRequirement(r, [], null)).toBeNull();
  });

  it('weights preferred items at half and reports required counts', () => {
    const c = requirementCoverage(job(), seeker());
    // 4 required met (4), Kafka preferred missed (0.5): 4 / 4.5
    expect(c).toEqual({ value: 0.889, note: '4/4 required' });
  });

  it('is null when nothing comparable is listed', () => {
    expect(requirementCoverage(job({ requirements: [] }), seeker()).value).toBeNull();
  });
});

describe('seniority, pay, location, recency', () => {
  it('scores seniority by ladder distance, with a step for changing track', () => {
    expect(seniorityDistanceValue('senior', 'senior')).toBe(1);
    expect(seniorityDistanceValue('senior', 'staff')).toBe(0.6);
    expect(seniorityDistanceValue('senior', 'principal')).toBe(0.25);
    expect(seniorityDistanceValue('junior', 'principal')).toBe(0);
    expect(seniorityDistanceValue('staff', 'manager')).toBe(0.6);
    expect(seniorityFit(job({ seniority: null }), seeker()).value).toBeNull();
  });

  it('scores pay against target, linear from the floor, null when unlisted or foreign', () => {
    expect(compFit(job(), seeker()).value).toBe(1);
    expect(compFit(job({ compMin: 150_000, compMax: 170_000 }), seeker()).value).toBe(0.65);
    expect(compFit(job({ compMin: null, compMax: null }), seeker()).value).toBeNull();
    expect(compFit(job({ compCurrency: 'EUR' }), seeker()).value).toBeNull();
  });

  it('scores location by mode and area', () => {
    expect(locationFit(job(), seeker()).value).toBe(1);
    const hybrid = job({ remoteType: 'hybrid', locations: [BELLEVUE] });
    expect(locationFit(hybrid, seeker()).value).toBe(1);
    const far = job({ remoteType: 'hybrid', locations: [AUSTIN] });
    expect(locationFit(far, seeker()).value).toBe(0);
    expect(locationFit(far, seeker({ relocationOk: true })).value).toBe(0.5);
  });

  it('halves freshness every 14 days and penalizes likely ghosts', () => {
    expect(recency(job({ postedAt: NOW }), NOW).value).toBe(1);
    expect(recency(job({ postedAt: daysAgo(14) }), NOW).value).toBe(0.5);
    expect(recency(job({ postedAt: NOW, ghostScore: 1 }), NOW).value).toBe(0.5);
    expect(recency(job({ postedAt: null, firstSeenAt: null }), NOW).value).toBeNull();
  });
});

describe('hard filters', () => {
  it.each([
    ['closed', job({ closedAt: daysAgo(1) }), seeker(), 'job_closed'],
    ['excluded company', job(), seeker({ excludedCompanyIds: ['c1'] }), 'company_excluded'],
    ['pay below floor', job({ compMin: 90_000, compMax: 120_000 }), seeker(), 'below_comp_floor'],
    [
      'on-site only for a remote seeker',
      job({ remoteType: 'onsite', locations: [SEATTLE] }),
      seeker({ workModes: ['remote'] }),
      'work_mode',
    ],
    ['out of area', job({ remoteType: 'hybrid', locations: [AUSTIN] }), seeker(), 'location'],
  ] as const)('%s', (_name, j, s, reason) => {
    expect(hardFilter(j, s, NOW)).toBe(reason);
    expect(scoreFit(j, s, { now: NOW })).toEqual({
      status: 'filtered',
      reason,
      weightsVersion: CURRENT_FIT_WEIGHTS.version,
    });
  });

  it('never filters on missing data: no pay, no locations, no work modes', () => {
    const j = job({ compMin: null, compMax: null, remoteType: null, locations: [] });
    expect(hardFilter(j, seeker({ workModes: [] }), NOW)).toBeNull();
  });

  it('keeps an out-of-area job when the seeker would relocate, or pay in another currency', () => {
    expect(
      hardFilter(
        job({ remoteType: 'hybrid', locations: [AUSTIN] }),
        seeker({ relocationOk: true }),
        NOW,
      ),
    ).toBeNull();
    expect(hardFilter(job({ compMax: 50_000, compCurrency: 'EUR' }), seeker(), NOW)).toBeNull();
  });
});

describe('knockouts (AC 2)', () => {
  const k = (
    kind: 'citizenship' | 'clearance' | 'licence' | 'on_site' | 'no_sponsorship' | 'other',
  ) => ({
    kind,
    detail: null,
  });

  it('zeroes the score whatever the components', () => {
    const cases = [
      [k('no_sponsorship'), { sponsorshipRequired: true, usPerson: false, clearance: 'none' }],
      [k('citizenship'), { sponsorshipRequired: false, usPerson: false, clearance: 'none' }],
      [k('clearance'), { sponsorshipRequired: false, usPerson: true, clearance: 'none' }],
    ] as const;
    for (const [ko, eligibility] of cases) {
      const r = scored(scoreFit(job({ knockouts: [ko] }), seeker({ eligibility }), { now: NOW }));
      expect(r.status).toBe('knocked_out');
      expect(r.score).toBe(0);
      expect(r.raw).toBeGreaterThan(0.8);
      expect(r.explanation).toMatch(/^Ruled out: requires /u);
    }
    const onSite = scoreFit(job({ knockouts: [k('on_site')] }), seeker({ workModes: ['remote'] }), {
      now: NOW,
    });
    expect(scored(onSite).score).toBe(0);
  });

  it('never guesses: unanswered eligibility and unverifiable kinds are unknowns, not knockouts', () => {
    const s = seeker({
      eligibility: { sponsorshipRequired: null, usPerson: null, clearance: null },
    });
    const j = job({
      knockouts: [k('no_sponsorship'), k('citizenship'), k('clearance'), k('licence'), k('other')],
    });
    const { hits, unknowns } = evaluateKnockouts(j, s);
    expect(hits).toEqual([]);
    expect(unknowns.map((u) => u.kind)).toEqual([
      'no_sponsorship',
      'citizenship',
      'clearance',
      'licence',
      'other',
    ]);
    const r = scored(scoreFit(j, s, { now: NOW }));
    expect(r.status).toBe('scored');
    expect(r.score).toBeGreaterThan(0);
    expect(r.explanation).toContain('Check: requires');
  });

  it('passes knockouts the user satisfies', () => {
    const j = job({ knockouts: [k('no_sponsorship'), k('citizenship')] });
    expect(evaluateKnockouts(j, seeker())).toEqual({ hits: [], unknowns: [] });
  });
});

describe('scores and explanations (AC 1)', () => {
  it('stores every component with a note and a non-empty explanation', () => {
    const r = scored(scoreFit(job(), seeker(), { now: NOW }));
    expect(Object.keys(r.components).sort()).toEqual([...COMPONENT_KEYS].sort());
    for (const key of COMPONENT_KEYS) expect(r.components[key].note).not.toBe('');
    expect(r.explanation).toMatch(/^Strong on skills \(4\/4 required\)/u);
    expect(r.weightsVersion).toBe('fit-w1');
  });

  it('redistributes the weight of missing components instead of counting them as zero', () => {
    const full = scored(scoreFit(job(), seeker(), { now: NOW }));
    const noPay = scored(scoreFit(job({ compMin: null, compMax: null }), seeker(), { now: NOW }));
    expect(noPay.raw).toBeCloseTo(full.raw, 1);
    expect(weightedSum(noPay.components, CURRENT_FIT_WEIGHTS)).toBeGreaterThan(0.85);
  });

  it('uses the rerank value when given, and is deterministic', () => {
    const low = scored(
      scoreFit(job(), seeker(), { now: NOW, rerank: { value: 0, note: 'off-domain' } }),
    );
    const high = scored(
      scoreFit(job(), seeker(), { now: NOW, rerank: { value: 1, note: 'on target' } }),
    );
    expect(high.score).toBeGreaterThan(low.score);
    expect(scoreFit(job(), seeker(), { now: NOW })).toEqual(
      scoreFit(job(), seeker(), { now: NOW }),
    );
  });

  it('scores a strong match high and a weak one low', () => {
    const strong = scored(scoreFit(job(), seeker(), { now: NOW }));
    const weak = scored(
      scoreFit(
        job({
          seniority: 'principal',
          compMin: 150_000,
          compMax: 155_000,
          postedAt: daysAgo(40),
          requirements: [req('Java'), req('Scala'), req('Spark'), req('Python', false)],
        }),
        seeker(),
        { now: NOW },
      ),
    );
    expect(strong.score).toBeGreaterThanOrEqual(85);
    expect(weak.score).toBeLessThan(25);
  });
});

describe('weights and calibration', () => {
  it('every exported version is well-formed', () => {
    assertValidWeights(FIT_WEIGHTS_V1);
    expect(() => {
      assertValidWeights({
        ...FIT_WEIGHTS_V1,
        knots: [
          [0, 0],
          [0.5, 60],
          [0.4, 70],
          [1, 100],
        ],
      });
    }).toThrow();
  });

  it('calibrates monotonically from 0 to 100', () => {
    let prev = -1;
    for (let x = 0; x <= 1.0001; x += 0.05) {
      const y = calibrate(x, FIT_WEIGHTS_V1.knots);
      expect(y).toBeGreaterThanOrEqual(prev);
      prev = y;
    }
    expect(calibrate(0, FIT_WEIGHTS_V1.knots)).toBe(0);
    expect(calibrate(1, FIT_WEIGHTS_V1.knots)).toBe(100);
    expect(calibrate(2, FIT_WEIGHTS_V1.knots)).toBe(100);
  });
});

describe('application strength', () => {
  it('multiplies fit, materials, timing and warm path, capped at 100', () => {
    expect(
      applicationStrength({ fit: 80, materials: null, daysSincePosting: 1, warmPath: false }),
    ).toEqual({
      score: 64,
      factors: { fit: 0.8, materials: 0.8, timing: 1, warmPath: 1 },
    });
    const best = applicationStrength({
      fit: 100,
      materials: { provenanceCoverage: 1, specificity: 1, voiceScore: 1 },
      daysSincePosting: 0,
      warmPath: true,
    });
    expect(best.score).toBe(100);
  });

  it('timing falls from 1 at three days to 0.6 at thirty', () => {
    expect(timingFactor(3)).toBe(1);
    expect(timingFactor(30)).toBe(0.6);
    expect(timingFactor(16.5)).toBe(0.8);
    expect(timingFactor(null)).toBe(0.85);
  });
});
