import { describe, expect, it } from 'vitest';
import {
  ONBOARDING_STEPS,
  START_STEPS,
  dueSteps,
  startProgress,
  wentPast,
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
      ...Array.from({ length: 12 }, () => 'upcoming'),
    ]);
  });

  it('resumes at the first step without an outcome, however the outcomes arrived (AC 2)', () => {
    const outcomes = new Map([
      ['titles', 'done'],
      ['profile', 'done'],
      ['targets', 'done'],
      ['ai_consent', 'done'],
      ['resume', 'done'],
    ] as const);
    expect(buildView(outcomes).currentStep).toBe('fact_review');
    expect(
      buildView({
        titles: 'done',
        profile: 'done',
        targets: 'done',
        ai_consent: 'done',
        resume: 'done',
      }).currentStep,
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
      targets: 'done',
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

describe('onboarding that shows jobs first (T-853)', () => {
  it('asks titles and place before the AI question and the resume, and keeps the three legal steps (D1)', () => {
    expect([...ONBOARDING_STEPS]).toEqual([
      'titles',
      'profile',
      'targets',
      'ai_consent',
      'resume',
      'fact_review',
      'standard_questions',
      'title_pack',
      'autonomy',
      'send_approval',
      'inbox',
      'extension',
      'first_results',
    ]);
    expect(START_STEPS).toEqual([
      'titles',
      'profile',
      'targets',
      'ai_consent',
      'resume',
      'fact_review',
    ]);
    // Every later step says what it waits for, and every step says why it is asked.
    for (const s of STEP_SPECS) {
      expect(s.why.length, s.id).toBeGreaterThan(20);
      expect(s.why, s.id).not.toMatch(/\u2014/);
    }
    expect(STEP_SPECS.filter((s) => s.when === 'first_prepared').map((s) => s.id)).toEqual([
      'standard_questions',
      'title_pack',
      'autonomy',
    ]);
    expect(STEP_SPECS.filter((s) => s.when === 'first_sent').map((s) => s.id)).toEqual([
      'send_approval',
      'inbox',
    ]);
    expect(STEP_SPECS.find((s) => s.id === 'extension')?.when).toBe('own_browser');
    expect(STEP_SPECS.find((s) => s.id === 'first_results')?.when).toBe('shown');
  });

  it('counts the start and the minutes left, and is done after the fact review', () => {
    const fresh = startProgress(buildView({}));
    expect(fresh).toEqual({ done: false, step: 1, of: 6, minutesLeft: 7 });
    const placed = startProgress(buildView({ titles: 'done', profile: 'done', targets: 'done' }));
    expect(placed).toEqual({ done: false, step: 4, of: 6, minutesLeft: 5 });
    const started = startProgress(
      buildView({
        titles: 'done',
        profile: 'done',
        targets: 'done',
        ai_consent: 'done',
        resume: 'done',
        fact_review: 'done',
      }),
    );
    expect(started).toEqual({ done: true, step: 6, of: 6, minutesLeft: 0 });
  });

  it('a step the sign-up ticked is never proof of passing a later one (T-869 D6)', () => {
    expect(wentPast(['titles', 'profile', 'targets'], 'ai_consent')).toBe(false);
    expect(wentPast(['titles', 'resume'], 'targets')).toBe(true);
    expect(wentPast(['titles', 'profile'], 'targets')).toBe(false);
  });
});

describe('later steps come back when they are needed (T-853 D4)', () => {
  it('names the open later steps whose moment has come, in order, and never a start step', () => {
    const view = buildView({ titles: 'done', profile: 'done', targets: 'done', inbox: 'skipped' });
    expect(dueSteps(view, new Set())).toEqual([]);
    expect(dueSteps(view, new Set(['first_prepared']))).toEqual([
      'standard_questions',
      'title_pack',
      'autonomy',
    ]);
    // A skipped step has an outcome, so it is not asked again.
    expect(dueSteps(view, new Set(['first_prepared', 'first_sent', 'start', 'shown']))).toEqual([
      'standard_questions',
      'title_pack',
      'autonomy',
      'send_approval',
    ]);
  });
});
