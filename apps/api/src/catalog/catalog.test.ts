import { describe, expect, it } from 'vitest';
import { allAttributions, attributionFor } from './attribution.js';
import { createCatalogService } from './service.js';

describe('attribution (T-201 AC3: O*NET attribution displayed per licence)', () => {
  it('returns the CC BY 4.0 notice with the modification statement for O*NET rows', () => {
    const [notice, ...rest] = attributionFor(['onet-31.1-cc-by-4.0', 'onet-31.1-cc-by-4.0']);
    expect(rest).toHaveLength(0);
    expect(notice?.licence).toBe('CC BY 4.0');
    expect(notice?.text).toContain('U.S. Department of Labor');
    expect(notice?.text).toContain('has modified');
  });

  it('returns only the notices for the tags present', () => {
    expect(attributionFor(['autopilot-overlay']).map((n) => n.licence)).toEqual(['Autopilot']);
    expect(attributionFor([])).toEqual([]);
    expect(allAttributions().length).toBeGreaterThanOrEqual(2);
  });
});

describe('catalog service', () => {
  it('runs in the given transaction, returns client fields only, and attaches the notices', async () => {
    const rows = [
      {
        id: 't1',
        title: 'Staff ML Engineer',
        normalized: 'staff ml engineer',
        family_id: 'f1',
        family_name: 'ML Engineering',
        onet_code: null,
        source: 'overlay',
        attribution: 'autopilot-overlay',
        synonyms: [],
        sim: 0.9,
        wsim: 0.9,
      },
    ];
    const tx = { execute: () => Promise.resolve({ rows }) };
    const result = await createCatalogService().searchTitles(tx, 'staff ml eng');
    expect(result.attributions.map((a) => a.licence)).toEqual(['Autopilot']);
    for (const hit of result.hits) expect(Object.keys(hit)).not.toContain('score');
  });
});
