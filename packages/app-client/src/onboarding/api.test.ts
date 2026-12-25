import { describe, expect, it } from 'vitest';
import { setup } from '../testing/section-setup.js';
import { loadOnboarding, recordOnboardingStep } from './index.js';

describe('Onboarding through a Call (T-905)', () => {
  it('loads the stepper and records a step as done or skipped', async () => {
    const { api, call } = setup();
    expect(await loadOnboarding(call)).toMatchObject({
      ok: true,
      value: { currentStep: 'titles', complete: false },
    });
    expect(await recordOnboardingStep(call, 'titles', 'done')).toMatchObject({ ok: true });
    expect(await recordOnboardingStep(call, 'inbox', 'skipped')).toMatchObject({ ok: true });
    expect(api.seen).toEqual([
      'GET /v1/onboarding',
      'POST /v1/onboarding/steps/titles',
      'POST /v1/onboarding/steps/inbox',
    ]);
    expect(api.bodies).toEqual([
      JSON.stringify({ outcome: 'done' }),
      JSON.stringify({ outcome: 'skipped' }),
    ]);
  });
});
