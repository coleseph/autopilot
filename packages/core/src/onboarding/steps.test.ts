import { describe, expect, it } from 'vitest';
import {
  ONBOARDING_STEPS,
  STEP_SPECS,
  StepNotAllowedError,
  assertCanRecord,
  buildView,
  isOnboardingStep,
} from './steps.js';

describe('onboarding stepper (T-208)', () => {
  it('has a spec for every step, in order', () => {
    expect(STEP_SPECS.map((s) => s.id)).toEqual([...ONBOARDING_STEPS]);
    expect(isOnboardingStep('titles')).toBe(true);
    expect(isOnboardingStep('nope')).toBe(false);
  });

  it('a new user starts at the first step', () => {
    const v = buildView({});
    expect(v.currentStep).toBe('titles');
    expect(v.complete).toBe(false);
    expect(v.steps.map((s) => s.status)).toEqual([
      'current',
      ...Array.from({ length: 11 }, () => 'upcoming'),
    ]);
  });

  it('resumes at the first step without an outcome, however the outcomes arrived (AC 2)', () => {
    const outcomes = new Map([
      ['titles', 'done'],
      ['profile', 'done'],
      ['ai_consent', 'done'],
      ['resume', 'done'],
    ] as const);
    expect(buildView(outcomes).currentStep).toBe('fact_review');
    expect(
      buildView({ titles: 'done', profile: 'done', ai_consent: 'done', resume: 'done' })
        .currentStep,
    ).toBe('fact_review');
  });

  it('is complete only when every step has an outcome and required steps are done', () => {
    const all = Object.fromEntries(ONBOARDING_STEPS.map((s) => [s, 'done'])) as Record<
      string,
      'done'
    >;
    expect(buildView(all).complete).toBe(true);
    expect(buildView({ ...all, inbox: 'done' } as never).complete).toBe(true);
    const skipped = {
      ...all,
      inbox: 'skipped',
      extension: 'skipped',
      title_pack: 'skipped',
    } as never;
    expect(buildView(skipped).complete).toBe(true);
    expect(buildView({ ...all, extension: undefined } as never).complete).toBe(false);
  });

  it('only skippable steps can be skipped', () => {
    expect(() => {
      assertCanRecord({}, 'titles', 'skipped');
    }).toThrow(StepNotAllowedError);
    const upToQuestions = {
      titles: 'done',
      profile: 'done',
      ai_consent: 'done',
      resume: 'done',
      fact_review: 'done',
      standard_questions: 'done',
    } as const;
    expect(() => {
      assertCanRecord(upToQuestions, 'title_pack', 'skipped');
    }).not.toThrow();
  });

  it('cannot jump ahead, but can redo an earlier step', () => {
    expect(() => {
      assertCanRecord({}, 'profile', 'done');
    }).toThrow(/out_of_order/);
    expect(() => {
      assertCanRecord({ titles: 'done' }, 'titles', 'done');
    }).not.toThrow();
    expect(() => {
      assertCanRecord({ titles: 'done' }, 'profile', 'done');
    }).not.toThrow();
  });

  it('inbox and extension may be declined, fact review may not', () => {
    const skippable = STEP_SPECS.filter((s) => s.skippable).map((s) => s.id);
    expect(skippable).toEqual(['title_pack', 'inbox', 'extension']);
  });
});
