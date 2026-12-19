import { describe, expect, it } from 'vitest';
import type { DataAccess, TitleHit } from '@autopilot/db';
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
  it('searches inside a user transaction and attaches the notices for the hits', async () => {
    let scopedTo: string | undefined;
    const access = {
      withUserTx: (userId: string) => {
        scopedTo = userId;
        return Promise.resolve([] as TitleHit[]);
      },
    } as unknown as DataAccess;
    const result = await createCatalogService(access).searchTitles('u-1', 'staff ml eng');
    expect(scopedTo).toBe('u-1');
    expect(result).toEqual({ hits: [], attributions: [] });
  });
});
