import { describe, expect, it } from 'vitest';
import { SENIORITY_KEYS } from '../jobs/seniority.js';
import { seniorityFit } from './components.js';
import { hardFilter } from './fit.js';
import { recallAdmits, recallFilterFor } from './recall-filter.js';
import type { JobPlace } from './types.js';
import {
  area,
  AUSTIN,
  BELLEVUE,
  job,
  NOW,
  REMOTE_US,
  SEATTLE,
  seeker,
} from './__tests__/builders.js';

const BERLIN: JobPlace = {
  kind: 'onsite',
  city: 'Berlin',
  region: 'BE',
  country: 'DE',
  lat: 52.52,
  lon: 13.405,
};
const TACOMA_NO_GEO: JobPlace = { ...SEATTLE, city: 'Tacoma', lat: null, lon: null };
const SEATTLE_NO_GEO: JobPlace = { ...SEATTLE, lat: null, lon: null };
const BARE_WA: JobPlace = { ...SEATTLE, region: 'WA' };

describe('T-831 what the vector search may leave out for a person', () => {
  it('never leaves out a job that passes the hard filters with a level that scores above zero', () => {
    const seekers = [
      seeker(),
      seeker({ workModes: ['onsite'] }),
      seeker({ workModes: ['remote', 'hybrid'], relocationOk: true }),
      seeker({ locations: [area('WA')], relocationOk: false }),
      seeker({ locations: [area('Seattle, WA', 10), area('Austin, TX', 25)], relocationOk: null }),
      seeker({ locations: [], workModes: [] }),
      seeker({
        titles: [
          { titleId: 't1', seniority: 'senior' },
          { titleId: 't2', seniority: 'manager' },
        ],
      }),
      seeker({ titles: [{ titleId: 't1', seniority: null }] }),
      seeker({ excludedCompanyIds: ['c-9'] }),
    ];
    const places: JobPlace[][] = [
      [],
      [SEATTLE],
      [BELLEVUE],
      [AUSTIN],
      [REMOTE_US],
      [TACOMA_NO_GEO],
      [SEATTLE_NO_GEO],
      [BARE_WA],
      [AUSTIN, SEATTLE],
    ];
    let pairs = 0;
    for (const s of seekers) {
      const spec = recallFilterFor(s);
      for (const locations of places)
        for (const remoteType of ['remote', 'hybrid', 'onsite', null] as const)
          for (const seniority of [null, ...SENIORITY_KEYS])
            for (const companyId of [null, 'c-9']) {
              const j = job({ locations, remoteType, seniority, companyId });
              const shown = hardFilter(j, s, NOW) === null && seniorityFit(j, s).value !== 0;
              if (shown) expect(recallAdmits(spec, j), JSON.stringify({ spec, j })).toBe(true);
              pairs += 1;
            }
    }
    expect(pairs).toBeGreaterThan(9_000);
  });

  it('keeps the levels within two steps of a target, and every level when a title names none', () => {
    const senior = recallFilterFor(seeker({ titles: [{ titleId: 't', seniority: 'senior' }] }));
    expect(senior.levels).toEqual([
      'junior',
      'mid',
      'senior',
      'staff',
      'principal',
      'manager',
      'senior_manager',
    ]);
    expect(
      recallFilterFor(seeker({ titles: [{ titleId: 't', seniority: null }] })).levels,
    ).toBeUndefined();
    expect(recallAdmits(senior, job({ seniority: 'vp' }))).toBe(false);
    expect(recallAdmits(senior, job({ seniority: null }))).toBe(true);
  });

  it('a person who will not relocate is limited to their areas; one who will is limited to the country', () => {
    const stays = recallFilterFor(
      seeker({ locations: [area('Seattle, WA', 30)], relocationOk: false, workModes: [] }),
    );
    expect(stays.areas).toHaveLength(1);
    expect(recallAdmits(stays, job({ remoteType: 'onsite', locations: [BELLEVUE] }))).toBe(true);
    expect(recallAdmits(stays, job({ remoteType: 'onsite', locations: [AUSTIN] }))).toBe(false);
    expect(recallAdmits(stays, job({ remoteType: 'onsite', locations: [] }))).toBe(true);
    expect(recallAdmits(stays, job({ remoteType: 'remote', locations: [AUSTIN] }))).toBe(true);
    const moves = recallFilterFor(
      seeker({ locations: [area('Seattle, WA', 30)], relocationOk: true, workModes: [] }),
    );
    expect(moves.areas).toBeUndefined();
    expect(moves.countries).toEqual(['US']);
    expect(recallAdmits(moves, job({ remoteType: 'onsite', locations: [AUSTIN] }))).toBe(true);
    expect(recallAdmits(moves, job({ remoteType: 'onsite', locations: [BERLIN] }))).toBe(false);
    expect(recallAdmits(moves, job({ remoteType: 'remote', locations: [BERLIN] }))).toBe(true);
  });

  it('a person with no places, modes, levels or excluded employers filters nothing', () => {
    const open = seeker({ locations: [], workModes: [], titles: [], excludedCompanyIds: [] });
    expect(recallFilterFor(open)).toEqual({});
  });
});

describe('T-830 the work types a person chose (AC 5)', () => {
  const contract = seeker({ workTypes: ['contract'] });
  const stated = (employmentType: string | null) => job({ employmentType });

  it('T-830 AC 5: a person who chose contract gets no job stated as permanent or an internship', () => {
    expect(hardFilter(stated('full_time'), contract, NOW)).toBe('work_type');
    expect(hardFilter(stated('part_time'), contract, NOW)).toBe('work_type');
    expect(hardFilter(stated('internship'), contract, NOW)).toBe('work_type');
    expect(hardFilter(stated('contract'), contract, NOW)).toBeNull();
    expect(hardFilter(stated('temporary'), contract, NOW)).toBeNull();
  });

  it('T-830 AC 5: a job that states no type stays, and an empty setting changes no match', () => {
    expect(hardFilter(stated(null), contract, NOW)).toBeNull();
    for (const t of ['full_time', 'part_time', 'contract', 'internship', 'temporary', null])
      expect(hardFilter(stated(t), seeker({ workTypes: [] }), NOW)).toBeNull();
    expect(recallFilterFor(seeker({ workTypes: [] })).employmentTypes).toBeUndefined();
  });

  it('T-830 AC 5: the search filter carries the allowed types, and the reference rule agrees with the hard filter', () => {
    const spec = recallFilterFor(seeker({ workTypes: ['contract', 'internship'] }));
    expect(spec.employmentTypes).toEqual(['contract', 'temporary', 'internship']);
    const perm = recallFilterFor(seeker({ workTypes: ['permanent'] }));
    const base = { seniority: null, remoteType: null, companyId: null, locations: [] };
    expect(recallAdmits(perm, { ...base, employmentType: 'contract' })).toBe(false);
    expect(recallAdmits(perm, { ...base, employmentType: 'part_time' })).toBe(true);
    expect(recallAdmits(perm, { ...base, employmentType: null })).toBe(true);
  });
});
