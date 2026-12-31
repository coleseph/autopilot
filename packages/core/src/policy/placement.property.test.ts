/**
 * Lane policy v2 (T-956): properties over random inputs. The truth table is placement.test.ts.
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { COVER_REFUSALS, type LanePolicyInputV2 } from '@autopilot/contracts';
import { CLICK_CATEGORIES, LEGAL_CLICK_CATEGORIES, placeApplication } from './placement.js';

// ---- Properties (fast-check) ----

const arbInput: fc.Arbitrary<LanePolicyInputV2> = fc.record({
  stage: fc.constantFrom('match', 'draft', 'submit'),
  ats: fc.record({
    kind: fc.oneof(
      fc.constantFrom('greenhouse', 'lever', 'ashby', 'workday', 'icims', 'workable'),
      fc.constant(null),
    ),
    adapterReady: fc.boolean(),
  }),
  accountRequired: fc.boolean(),
  assessmentRequired: fc.boolean(),
  form: fc.record({
    known: fc.boolean(),
    unknownRequiredFields: fc.integer({ min: 0, max: 4 }),
    untrustedRequiredFields: fc.integer({ min: 0, max: 3 }),
    minRequiredConfidence: fc.option(fc.double({ min: 0, max: 1, noNaN: true }), { nil: null }),
  }),
  riskyIntents: fc.array(
    fc.record({
      intent: fc.constantFrom('work_authorization', 'sponsorship', 'criminal_history'),
      confirmed: fc.boolean(),
    }),
    { maxLength: 3 },
  ),
  knockoutUnknowns: fc.integer({ min: 0, max: 3 }),
  autonomy: fc.constantFrom('auto', 'one_tap', 'manual'),
  autoAvailable: fc.boolean(),
  systemOpen: fc.boolean(),
  terms: fc.constantFrom('auto_allowed', 'one_click', 'manual'),
  interactiveCheckDaysAgo: fc.option(fc.integer({ min: 0, max: 90 }), { nil: null }),
  cover: fc.oneof(
    fc.constant({ covered: true as const }),
    fc.constantFrom(...COVER_REFUSALS).map((reason) => ({ covered: false as const, reason })),
  ),
  certification: fc.boolean(),
  reservedBy: fc.constantFrom('placer', 'user', null),
  dailyRemaining: fc.integer({ min: 0, max: 5 }),
  jobOpen: fc.boolean(),
  duplicateApplied: fc.boolean(),
  scam: fc.boolean(),
  companyExcluded: fc.boolean(),
  companyConfirmed: fc.boolean(),
  fit: fc.record({
    score: fc.option(fc.double({ min: 0, max: 100, noNaN: true }), { nil: null }),
    minimum: fc.double({ min: 0, max: 100, noNaN: true }),
  }),
});

describe('placeApplication properties (T-956)', () => {
  it('T-956 AC 1: every click names terms, a check, an account, a certification, the person’s choice or rollout', async () => {
    await fc.assert(
      fc.property(arbInput, (i) => {
        const p = placeApplication(i);
        if (p.outcome !== 'click') return;
        // Nothing of an earlier class failed, and every reason left is a categorised click.
        expect(p.reasons.length).toBeGreaterThan(0);
        for (const r of p.reasons) {
          expect(r.outcome).toBe('click');
          expect(CLICK_CATEGORIES).toContain(r.category);
        }
      }),
      { numRuns: 3000 },
    );
  });

  it('rollout is the one category ADR-0033 does not list as a legal reason', () => {
    expect(CLICK_CATEGORIES.filter((c) => !LEGAL_CLICK_CATEGORIES.includes(c))).toEqual([
      'rollout',
    ]);
  });

  it('T-956 AC 2: a weak match the placer chose never produces a click request', async () => {
    await fc.assert(
      fc.property(arbInput, (i) => {
        const weak =
          i.reservedBy !== 'user' &&
          ((i.fit.score !== null && i.fit.score < i.fit.minimum) ||
            (!i.cover.covered && i.cover.reason === 'below_min_fit'));
        if (!weak) return;
        expect(['manual', 'skip']).toContain(placeApplication(i).outcome);
      }),
      { numRuns: 3000 },
    );
  });

  it('send means no rule failed, and only a covered, open, allowed application is sent', async () => {
    await fc.assert(
      fc.property(arbInput, (i) => {
        const p = placeApplication(i);
        if (p.outcome !== 'send') return;
        expect(p.reasons).toEqual([]);
        expect(p.lane).toBe('auto');
        expect(i.cover.covered).toBe(true);
        expect(i.terms).toBe('auto_allowed');
        expect(i.systemOpen && i.autoAvailable && i.jobOpen).toBe(true);
        expect(i.certification || i.accountRequired || i.duplicateApplied || i.scam).toBe(false);
      }),
      { numRuns: 3000 },
    );
  });

  it('is deterministic and never throws', async () => {
    await fc.assert(
      fc.property(arbInput, (i) => {
        expect(placeApplication(i)).toEqual(placeApplication(structuredClone(i)));
      }),
      { numRuns: 500 },
    );
  });
});
