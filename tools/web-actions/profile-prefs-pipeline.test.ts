import {
  applicationsDetail,
  applicationsList,
  applicationsReady,
  preferencesPut,
  profilesOverridesDelete,
  profilesOverridesPut,
} from '@autopilot/contracts';
import { describe, expect, it, vi } from 'vitest';
import { API_FAILURES, form, R1, R2, redirectOf, useWebHarness } from './harness.js';

// The Next modules resolve from apps/web, so the mocks name them by that path.
const next = await vi.hoisted(async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(new URL('../../apps/web/package.json', import.meta.url));
  return {
    headers: req.resolve('next/headers'),
    navigation: req.resolve('next/navigation'),
    cache: req.resolve('next/cache'),
  };
});
vi.mock(next.headers, async () => (await import('./next-mocks.js')).headersModule);
vi.mock(next.navigation, async () => (await import('./next-mocks.js')).navigationModule);
vi.mock(next.cache, async () => (await import('./next-mocks.js')).cacheModule);

const prefs = await import('../../apps/web/src/app/(app)/profiles/pref-actions.js');
const { createApiPipelineSource } = await import('../../apps/web/src/pipeline/api-source.js');
const api = useWebHarness();
const BASE = `/profiles/${R1}`;

describe('profile preference actions (T-811)', () => {
  it('saves preferences, and names the money field that is not a number', async () => {
    expect(await redirectOf(() => prefs.savePreferencesAction(form({ profileId: R1 })))).toBe(
      `${BASE}/preferences?notice=prefs_saved`,
    );
    expect(
      await redirectOf(() =>
        prefs.savePreferencesAction(form({ profileId: R1, compFloor: 'lots' })),
      ),
    ).toBe(`${BASE}/preferences?error=invalid&fe=compFloor.invalid_type`);
    expect(await redirectOf(() => prefs.savePreferencesAction(form({ profileId: 'x' })))).toBe(
      '/profiles?error=invalid',
    );
  });

  it.each(API_FAILURES)('an API %s shows %s, never its text', async (code, reason) => {
    for (const [route, run] of [
      [preferencesPut, () => prefs.savePreferencesAction(form({ profileId: R1 }))],
      [
        profilesOverridesPut,
        () =>
          prefs.saveOverrideAction(form({ profileId: R1, intentKey: 'work_auth', value: 'Yes' })),
      ],
      [
        profilesOverridesDelete,
        () => prefs.clearOverrideAction(form({ profileId: R1, intentKey: 'work_auth' })),
      ],
    ] as const) {
      api.current().failNext({ route, code });
      const to = await redirectOf(run);
      expect(to).toContain(`error=${reason}`);
      expect(to).not.toMatch(/planted|trace/);
    }
  });

  it('saves and clears a per-profile answer; refuses a bad key or an empty value before the API', async () => {
    const f = (extra: Record<string, string>) =>
      form({ profileId: R1, intentKey: 'work_auth', ...extra });
    expect(await redirectOf(() => prefs.saveOverrideAction(f({ value: 'Yes' })))).toBe(
      `${BASE}/answers?notice=answer_saved`,
    );
    expect(await redirectOf(() => prefs.clearOverrideAction(f({})))).toBe(
      `${BASE}/answers?notice=answer_cleared`,
    );
    expect(await redirectOf(() => prefs.saveOverrideAction(f({ value: '  ' })))).toBe(
      `${BASE}/answers?error=invalid&fe=value.too_small&q=work_auth`,
    );
    expect(
      await redirectOf(() => prefs.saveOverrideAction(f({ intentKey: 'Bad Key', value: 'x' }))),
    ).toBe(`${BASE}/answers?error=invalid`);
    expect(await redirectOf(() => prefs.clearOverrideAction(form({ profileId: 'x' })))).toBe(
      '/profiles?error=invalid',
    );
  });
});

describe('the applications source reads through the API (T-811)', () => {
  it('lists, lists the ready ones and reads one application', async () => {
    const source = createApiPipelineSource();
    expect(await source.list()).toEqual([]);
    expect(await source.ready()).toEqual([]);
    expect((await source.get(R1))?.id).toBe(R1);
    expect(await source.get(R2)).toBeNull();
    expect(
      [applicationsList, applicationsReady, applicationsDetail].map((r) => api.current().called(r)),
    ).toEqual([true, true, true]);
  });

  it.each(API_FAILURES)('an API %s becomes the retry error, never the API text', async (code) => {
    const source = createApiPipelineSource();
    api.current().failNext({ route: applicationsList, code });
    await expect(source.list()).rejects.toThrow('pipeline source is not available');
    api.current().failNext({ route: applicationsReady, code });
    await expect(source.ready()).rejects.toThrow('pipeline source is not available');
    api.current().failNext({ route: applicationsDetail, code });
    await expect(source.get(R1)).rejects.toThrow('pipeline source is not available');
  });
});
