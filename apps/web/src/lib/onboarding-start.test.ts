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
      true,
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
    expect(parseStart(form([['place', 'Denver']]), true)).toEqual({ ok: false, error: 'no_title' });
    const six = Array.from(
      { length: 6 },
      (_, n) => ['titleId', `0190f000-0000-7000-8000-00000000001${String(n)}`] as [string, string],
    );
    expect(parseStart(form(six), true)).toEqual({ ok: false, error: 'too_many' });
    expect(parseStart(form([['titleId', T1]]), true)).toEqual({ ok: false, error: 'no_place' });
    // After a claim the place is saved already: titles alone are enough.
    expect(parseStart(form([['titleId', T1]]), false).ok).toBe(true);
  });

  it('starts the preferences with the place and the modes only', () => {
    const body = startPreferences({
      titleIds: [T1],
      firstTitle: 'x',
      place: '',
      modes: ['remote'],
    });
    expect(body.locations).toEqual([]);
    expect(body.workModes).toEqual(['remote']);
    expect(body.visaSponsorshipNeeded).toBeNull();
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
