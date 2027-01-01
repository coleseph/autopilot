import { describe, expect, it } from 'vitest';
import { ID, setup } from '../testing/section-setup.js';
import { callForm } from '../form.js';
import {
  createProfile,
  deleteOverride,
  loadPreferences,
  loadProfile,
  loadProfiles,
  loadResolved,
  putOverride,
  runProfileAction,
  savePreferences,
  saveTitles,
  searchTitles,
  updateProfile,
} from './index.js';

describe('Profiles through a Call (T-905)', () => {
  it('lists, reads, creates and runs each profile action by its own route', async () => {
    const { api, call } = setup();
    expect(await loadProfiles(call, false)).toEqual({ ok: true, value: [] });
    expect(await loadProfiles(call, true)).toMatchObject({ ok: true });
    expect(await loadProfile(call, ID)).toMatchObject({ ok: true, value: { name: 'Backend' } });
    expect(await createProfile(call, { name: 'Backend' })).toMatchObject({ ok: true });
    await createProfile(call, { name: 'B', autonomy: 'one_tap', dailyCap: 3, weeklyCap: 9 });
    for (const action of ['duplicate', 'archive', 'make_default'] as const) {
      expect(await runProfileAction(call, action, ID)).toMatchObject({ ok: true });
    }
    expect(api.seen).toEqual([
      'GET /v1/profiles',
      'GET /v1/profiles',
      `GET /v1/profiles/${ID}`,
      'POST /v1/profiles',
      'POST /v1/profiles',
      `POST /v1/profiles/${ID}/duplicate`,
      `POST /v1/profiles/${ID}/archive`,
      `POST /v1/profiles/${ID}/make-default`,
    ]);
    expect(api.bodies).toEqual([
      JSON.stringify({ name: 'Backend' }),
      JSON.stringify({ name: 'B', autonomy: 'one_tap', dailyCap: 3, weeklyCap: 9 }),
    ]);
  });

  it('saves settings, titles in priority order, preferences and overrides', async () => {
    const { api, call } = setup();
    const settings = {
      name: 'Backend',
      autonomy: null,
      dailyCap: null,
      weeklyCap: null,
      fitThreshold: null,
      contactEmailOverride: null,
    };
    expect(await updateProfile(call, ID, settings)).toMatchObject({ ok: true });
    expect(await saveTitles(call, ID, ['t1', ID])).toMatchObject({ ok: true });
    expect(api.bodies).toContain(
      JSON.stringify({
        titles: [
          { titleId: 't1', priority: 0 },
          { titleId: ID, priority: 1 },
        ],
      }),
    );
    expect(await searchTitles(call, 'eng')).toEqual({
      ok: true,
      value: { hits: [], attributions: [] },
    });
    expect(await loadPreferences(call, ID)).toMatchObject({
      ok: true,
      // T-869: this API does not know the work types yet, so none is chosen.
      value: { compCurrency: 'USD', workTypes: [] },
    });
    expect(
      await savePreferences(call, ID, {
        compFloor: null,
        compTarget: null,
        compCurrency: 'USD',
        compBasis: 'base',
        locations: [],
        workModes: ['remote'],
        workTypes: [],
        relocationOk: null,
        careerStage: null,
        graduation: null,
        companySizes: [],
        industries: [],
        excludedCompanyNames: [],
        visaSponsorshipNeeded: null,
        startDate: null,
      }),
    ).toMatchObject({ ok: true });
    expect(await loadResolved(call, ID)).toMatchObject({
      ok: true,
      value: { allowance: { day: 5 } },
    });
    expect(await putOverride(call, ID, 'work_authorization', 'yes')).toMatchObject({ ok: true });
    expect(await deleteOverride(call, ID, 'work_authorization')).toMatchObject({ ok: true });
    expect(api.seen).toContain(`PUT /v1/profiles/${ID}/overrides/work_authorization`);
    expect(api.seen).toContain(`DELETE /v1/profiles/${ID}/overrides/work_authorization`);
  });

  it('gives a form the API issues for an invalid request and none for other failures', async () => {
    const { call } = setup();
    const bad = await callForm(call, () => {
      throw new Error('boom');
    });
    expect(bad).toEqual({ ok: false, reason: 'unavailable', issues: [] });
  });
});
