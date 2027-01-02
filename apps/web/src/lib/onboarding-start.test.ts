import type { Preferences } from '@autopilot/contracts';
import { buildView } from '@autopilot/core';
import { describe, expect, it } from 'vitest';
import {
  parseStart,
  progressLine,
  showFirstJobs,
  startPreferences,
  startProgress,
} from './onboarding-start.js';

const T1 = '0190f000-0000-7000-8000-000000000001';
const T2 = '0190f000-0000-7000-8000-000000000002';
const BOTH = { title: true, place: true };
const form = (entries: [string, string][]) => {
  const f = new FormData();
  for (const [k, v] of entries) f.append(k, v);
  return f;
};

describe('onboarding start card (T-853 D3)', () => {
  it('reads titles, the first title name, the place and the modes', () => {
    const r = parseStart(
      form([
        ['titleId', T1],
        ['titleId', T1],
        ['titleId', 'not-an-id'],
        ['titleId', T2],
        [`label:${T1}`, 'Support engineer'],
        ['place', '  Denver, CO '],
        ['mode', 'remote'],
        ['mode', 'moon'],
      ]),
      BOTH,
    );
    expect(r).toEqual({
      ok: true,
      input: {
        titleIds: [T1, T2],
        firstTitle: 'Support engineer',
        place: 'Denver, CO',
        modes: ['remote'],
      },
    });
  });

  it('refuses no title, too many titles, and no place while the place step is open', () => {
    expect(parseStart(form([['place', 'Denver']]), BOTH)).toEqual({ ok: false, error: 'no_title' });
    const six = Array.from(
      { length: 6 },
      (_, n) => ['titleId', `0190f000-0000-7000-8000-00000000001${String(n)}`] as [string, string],
    );
    expect(parseStart(form(six), BOTH)).toEqual({ ok: false, error: 'too_many' });
    expect(parseStart(form([['titleId', T1]]), BOTH)).toEqual({ ok: false, error: 'no_place' });
    // After a claim the place is saved already: titles alone are enough.
    expect(parseStart(form([['titleId', T1]]), { title: true, place: false }).ok).toBe(true);
  });

  it('takes the place alone when the titles are saved, and Hybrid or In the office only with a city', () => {
    const placeOnly = { title: false, place: true };
    expect(parseStart(form([['place', 'Denver, CO']]), placeOnly)).toMatchObject({
      ok: true,
      input: { titleIds: [], place: 'Denver, CO' },
    });
    expect(parseStart(form([['mode', 'remote']]), placeOnly).ok).toBe(true);
    for (const mode of ['hybrid', 'onsite']) {
      expect(parseStart(form([['mode', mode]]), placeOnly)).toEqual({
        ok: false,
        error: 'no_place',
      });
    }
  });

  it('keeps what sign-up saved and changes only the place and the work modes', () => {
    const current: Preferences = {
      profileId: T1,
      compFloor: 120_000,
      compTarget: null,
      compCurrency: 'USD',
      compBasis: 'base',
      locations: [],
      workModes: [],
      workTypes: ['permanent'],
      relocationOk: null,
      companySizes: [],
      industries: [],
      excludedCompanies: [{ id: T2, name: 'Acme' }],
      unresolvedCompanyNames: [],
      visaSponsorshipNeeded: true,
      startDate: null,
      careerStage: 'student',
      graduation: '2027-05',
    };
    const body = startPreferences(
      { titleIds: [T1], firstTitle: 'x', place: 'Denver, CO', modes: ['remote'] },
      current,
    );
    expect(body).toMatchObject({
      compFloor: 120_000,
      workTypes: ['permanent'],
      visaSponsorshipNeeded: true,
      excludedCompanyNames: ['Acme'],
      careerStage: 'student',
      graduation: '2027-05',
      locations: [{ text: 'Denver, CO' }],
      workModes: ['remote'],
    });
    // No new place: the saved one stays.
    const kept = startPreferences(
      { titleIds: [], firstTitle: '', place: '', modes: ['remote'] },
      {
        ...current,
        locations: [
          {
            text: 'Austin, TX',
            kind: 'city',
            city: 'Austin',
            region: 'TX',
            country: 'US',
            resolved: true,
            radiusMiles: 25,
          },
        ],
      },
    );
    expect(kept.locations).toEqual([{ text: 'Austin, TX', radiusMiles: 25 }]);
  });

  it('says where the person stands and shows the jobs only between the place and the end of the start', () => {
    expect(progressLine(startProgress(buildView({})))).toBe('Step 1 of 6, about 7 minutes left');
    const placed = buildView({ titles: 'done', profile: 'done', targets: 'done' });
    expect(showFirstJobs(placed)).toBe(true);
    expect(showFirstJobs(buildView({ titles: 'done' }))).toBe(false);
    const started = buildView({
      titles: 'done',
      profile: 'done',
      targets: 'done',
      ai_consent: 'done',
      resume: 'done',
      fact_review: 'done',
    });
    expect(showFirstJobs(started)).toBe(false);
    expect(progressLine(startProgress(started))).toBe('You are set up');
  });
});
