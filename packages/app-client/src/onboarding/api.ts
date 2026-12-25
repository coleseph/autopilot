/**
 * Calls for the first-login stepper (T-208), moved from apps/web/src/lib/onboarding-api.ts (T-905).
 * The API owns the resume position and checks each step's precondition before it records `done`.
 */
import {
  callRoute,
  onboardingGet,
  onboardingRecordStep,
  type OnboardingStepId,
  type OnboardingView,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';

export function loadOnboarding(call: Call): Promise<Outcome<OnboardingView>> {
  return call((opts) => callRoute(onboardingGet, undefined, opts));
}

export function recordOnboardingStep(
  call: Call,
  step: OnboardingStepId,
  outcome: 'done' | 'skipped',
): Promise<Outcome<OnboardingView>> {
  return call((opts) =>
    callRoute(onboardingRecordStep, { params: { step }, body: { outcome } }, opts),
  );
}
