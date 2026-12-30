/** T-852: the one-sentence reason a job fits and its biggest gap, from the stored components. */
import { describe, expect, it } from 'vitest';
import { fitSummary } from './card.js';

const part = (value: number | null, note: string) => ({ value, note });
const components = {
  requirementCoverage: part(0.9, '9/10 required'),
  seniorityFit: part(1, 'job senior'),
  compFit: part(0.2, 'below target'),
  locationFit: part(1, 'remote'),
  recency: part(0.95, '1d old'),
  rerank: part(null, 'not reranked'),
  knockouts: [],
  unknowns: [],
};

describe('T-852 fitSummary', () => {
  it('names the strongest measures in one sentence and the weakest as the gap', () => {
    expect(fitSummary(components)).toEqual({
      reason: 'Strong on level (job senior) and location (remote).',
      gap: 'Pay: below target.',
    });
  });

  it('falls back to the best measure when none is strong, and to an unanswered requirement', () => {
    expect(
      fitSummary({
        ...components,
        requirementCoverage: part(0.6, '3/5 required'),
        seniorityFit: part(null, 'job level unknown'),
        compFit: part(null, 'no pay listed'),
        locationFit: part(null, 'location unknown'),
        recency: part(null, 'posting date unknown'),
        unknowns: [{ kind: 'clearance', detail: 'Active TS' }],
      }),
    ).toEqual({
      reason: 'Best match is skills (3/5 required).',
      gap: 'Check: requires security clearance (Active TS).',
    });
  });

  it('says nothing it cannot read', () => {
    expect(fitSummary(null)).toEqual({ reason: null, gap: null });
    expect(fitSummary({ requirementCoverage: 'x' })).toEqual({ reason: null, gap: null });
  });
});
