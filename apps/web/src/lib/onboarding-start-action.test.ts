/** The start card's server action (T-853 D3): what it saves, in which order, and where it goes. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const redirects: string[] = [];
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    redirects.push(to);
    throw new Error('NEXT_REDIRECT');
  },
}));
vi.mock('./session.js', () => ({ requireSession: () => Promise.resolve({ userId: 'u' }) }));
vi.mock('./server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
const calls: string[] = [];
let view: unknown;
let profiles: unknown[] = [];
let refuse = '';
let sent: unknown = null;
const NOTHING = {
  profileId: '0190f000-0000-7000-8000-000000000001',
  compFloor: null,
  compTarget: null,
  compCurrency: 'USD',
  compBasis: 'base',
  locations: [],
  workModes: [],
  workTypes: [],
  relocationOk: null,
  companySizes: [],
  industries: [],
  excludedCompanies: [],
  unresolvedCompanyNames: [],
  visaSponsorshipNeeded: null,
  startDate: null,
};
let saved: unknown = NOTHING;
const ok = (name: string, value: unknown = {}) => {
  calls.push(name);
  return Promise.resolve(
    refuse === name ? { ok: false, reason: 'unavailable' } : { ok: true, value },
  );
};
vi.mock('./onboarding-api.js', () => ({
  loadOnboarding: () => Promise.resolve({ ok: true, value: view }),
  recordOnboardingStep: (_d: unknown, step: string) => ok(`record ${step}`),
}));
const P = '0190f000-0000-7000-8000-000000000001';
const T1 = '0190f000-0000-7000-8000-000000000002';
const T0 = '0190f000-0000-7000-8000-000000000003';
vi.mock('./profiles-api.js', () => ({
  loadProfiles: () => Promise.resolve({ ok: true, value: profiles }),
  createProfile: (_d: unknown, input: { name: string }) =>
    ok(`create ${input.name}`, { id: P, titles: [], isDefault: true, archivedAt: null }),
  saveTitles: (_d: unknown, _p: string, ids: string[]) => ok(`titles ${ids.join(',')}`),
  loadPreferences: () => Promise.resolve({ ok: true, value: saved }),
  savePreferences: (_d: unknown, _p: string, body: { locations: unknown[] }) => {
    sent = body;
    return ok(`prefs ${JSON.stringify(body.locations)}`);
  },
}));

const { saveStartAction } = await import('../app/(app)/onboarding/actions.js');

const steps = (done: string[]) => ({
  steps: ['titles', 'profile', 'targets', 'ai_consent'].map((id) => ({
    id,
    label: id,
    skippable: false,
    status: done.includes(id) ? 'done' : 'upcoming',
  })),
  currentStep: null,
  complete: false,
});
const form = (entries: [string, string][]) => {
  const f = new FormData();
  for (const [k, v] of entries) f.append(k, v);
  return f;
};
const run = async (f: FormData) => {
  await expect(saveStartAction(f)).rejects.toThrow('NEXT_REDIRECT');
  return redirects.at(-1);
};

beforeEach(() => {
  calls.length = 0;
  redirects.length = 0;
  profiles = [];
  refuse = '';
  sent = null;
  saved = NOTHING;
  view = steps([]);
});

describe('saving the start card (T-853 D3)', () => {
  it('makes the profile from the first title, saves titles and place, then records the three steps in order', async () => {
    const to = await run(
      form([
        ['titleId', T1],
        [`label:${T1}`, 'Support engineer'],
        ['place', 'Denver, CO'],
        ['tq', 'support'],
      ]),
    );
    expect(calls).toEqual([
      'create Support engineer',
      `titles ${T1}`,
      'prefs [{"text":"Denver, CO"}]',
      'record titles',
      'record profile',
      'record targets',
    ]);
    expect(to).toBe('/onboarding?start=saved#first-jobs');
  });

  it('after a claim keeps the saved place and the profile, adds the titles and records only what is open', async () => {
    view = steps(['profile', 'targets']);
    profiles = [{ id: P, isDefault: true, archivedAt: null, titles: [{ titleId: T0 }] }];
    await run(form([['titleId', T1]]));
    expect(calls).toEqual([`titles ${T0},${T1}`, 'record titles']);
  });

  it('after a claim that gave pay and no place keeps the pay and the work type, and takes the place alone', async () => {
    view = steps(['titles', 'profile']);
    profiles = [{ id: P, isDefault: true, archivedAt: null, titles: [{ titleId: T0 }] }];
    saved = { ...NOTHING, compFloor: 90_000, workTypes: ['contract'] };
    await run(form([['place', 'Denver, CO']]));
    expect(calls).toEqual(['prefs [{"text":"Denver, CO"}]', 'record targets']);
    expect(sent).toMatchObject({
      compFloor: 90_000,
      workTypes: ['contract'],
      locations: [{ text: 'Denver, CO' }],
    });
  });

  it('goes back with the reason and the search, never the place, and records nothing after a failure', async () => {
    expect(
      await run(
        form([
          ['place', 'Denver, CO'],
          ['tq', 'support'],
        ]),
      ),
    ).toBe('/onboarding?start=no_title&tq=support#start');
    expect(calls).toEqual([]);
    refuse = `titles ${T1}`;
    const to = await run(
      form([
        ['titleId', T1],
        ['place', 'Denver, CO'],
      ]),
    );
    expect(to).toBe('/onboarding?start=unavailable#start');
    expect(to).not.toContain('Denver');
    expect(calls.some((c) => c.startsWith('record'))).toBe(false);
  });
});
