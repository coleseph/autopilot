import { describe, expect, it } from 'vitest';
import {
  loadBlockSuggestions,
  loadVisibility,
  renewVisibility,
  saveVisibility,
  stopVisibility,
} from './index.js';
import { setup } from '../testing/section-setup.js';

const FACTS = {
  skills: true,
  region: false,
  workModes: false,
  relocationOk: false,
  activeThisMonth: false,
};

describe('Visibility through a Call (T-975)', () => {
  it('reads the state and the suggestions, saves with the acknowledged warning, renews and stops', async () => {
    const { api, call } = setup();
    expect(await loadVisibility(call)).toMatchObject({ ok: true, value: { status: 'active' } });
    expect(await loadBlockSuggestions(call)).toMatchObject({
      ok: true,
      value: { unmatched: ['TinyCo'] },
    });
    const blocks = [
      { companyId: '018f0000-0000-7000-8000-0000000000a2', source: 'current_job' as const },
    ];
    expect(await saveVisibility(call, { chosenFacts: FACTS, blocks })).toMatchObject({ ok: true });
    expect(await renewVisibility(call)).toMatchObject({ ok: true });
    expect(await stopVisibility(call)).toMatchObject({ ok: true });
    expect(api.seen).toEqual([
      'GET /v1/visibility',
      'GET /v1/visibility/block-suggestions',
      'PUT /v1/visibility',
      'POST /v1/visibility/renew',
      'POST /v1/visibility/withdraw',
    ]);
    expect(JSON.parse(api.bodies[0] ?? '{}')).toEqual({
      chosenFacts: FACTS,
      blocks,
      warningAcknowledged: true,
    });
  });
});
