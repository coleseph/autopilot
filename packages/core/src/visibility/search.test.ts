import { describe, expect, it } from 'vitest';
import { countBucket, SearchFilters } from './search.js';

const FAMILY = '3b6c1a52-1b4a-4f0e-9e0a-2f2f9b1d7c11';

describe('T-975 AC 3: search filters only narrow', () => {
  it('accepts the closed shape', () => {
    expect(
      SearchFilters.safeParse({
        roleFamilies: [FAMILY],
        levelBands: ['senior'],
        skills: ['python', 'sql'],
        regions: ['US/CA'],
        workModes: ['remote'],
      }).success,
    ).toBe(true);
  });
  it('refuses negative filters, unknown keys, empty filters and oversize lists', () => {
    for (const bad of [
      { notSkills: ['python'] },
      { without: { skills: ['python'] } },
      { excludeRegions: ['US/TX'] },
      {},
      { skills: [] },
      { skills: Array.from({ length: 11 }, (_, i) => `skill ${String.fromCharCode(97 + i)}`) },
      { skills: ['acme.com'] },
      { levelBands: ['intern'] },
      { roleFamilies: ['not-a-uuid'] },
    ])
      expect(SearchFilters.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
  it('buckets counts as the design says', () => {
    expect([0, 9, 10, 24, 25, 49, 50, 99, 100].map(countBucket)).toEqual([
      'under_10',
      'under_10',
      '10_24',
      '10_24',
      '25_49',
      '25_49',
      '50_99',
      '50_99',
      '100_plus',
    ]);
  });
});
