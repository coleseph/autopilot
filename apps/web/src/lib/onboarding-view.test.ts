import { OnboardingStepId, type OnboardingView } from '@autopilot/contracts';
import { ONBOARDING_STEPS, STEP_SPECS } from '@autopilot/core';
import { describe, expect, it } from 'vitest';
import { NAV_SECTIONS } from './nav.js';
import { parseStep, progressText, STEP_COPY } from './onboarding-view.js';

describe('onboarding copy (T-208)', () => {
  it('has copy for every step the server knows, and the contract and core agree', () => {
    expect(OnboardingStepId.options).toEqual([...ONBOARDING_STEPS]);
    expect(Object.keys(STEP_COPY).sort()).toEqual([...ONBOARDING_STEPS].sort());
  });

  it('links every step to a real section of the app', () => {
    const hrefs = new Set(NAV_SECTIONS.map((s) => s.href));
    for (const [id, c] of Object.entries(STEP_COPY)) {
      expect(hrefs.has(c.href), id).toBe(true);
    }
  });

  it('explains how to skip exactly the steps that can be skipped', () => {
    for (const spec of STEP_SPECS) {
      expect(STEP_COPY[spec.id].skipNote !== undefined, spec.id).toBe(spec.skippable);
    }
  });

  it('uses plain language: no code-like words or em dashes', () => {
    for (const c of Object.values(STEP_COPY)) {
      expect(`${c.what} ${c.linkLabel} ${c.skipNote ?? ''}`).not.toMatch(/—|_|\bundefined\b/);
    }
  });

  it('counts finished steps and rejects an unknown step id', () => {
    const view: OnboardingView = {
      steps: [
        { id: 'titles', label: 'a', skippable: false, status: 'done' },
        { id: 'profile', label: 'b', skippable: false, status: 'skipped' },
        { id: 'resume', label: 'c', skippable: false, status: 'current' },
      ],
      currentStep: 'resume',
      complete: false,
    };
    expect(progressText(view)).toBe('2 of 3 steps finished');
    expect(parseStep('resume')).toBe('resume');
    expect(parseStep('../etc')).toBeUndefined();
    expect(parseStep(null)).toBeUndefined();
  });
});
