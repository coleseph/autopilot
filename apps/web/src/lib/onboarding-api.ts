/**
 * Server-side calls for the first-login stepper (T-208). Like the other pages, every call goes
 * through the API with the visitor's own cookies and CSRF token; the API owns the resume position
 * and checks each step's precondition before it records `done`.
 */
import {
  callRoute,
  onboardingGet,
  onboardingRecordStep,
  type OnboardingStepId,
  type OnboardingView,
} from '@autopilot/contracts';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type ApiDeps = SupportApiDeps;

export function loadOnboarding(deps: ApiDeps): Promise<Outcome<OnboardingView>> {
  return call(deps, (opts) => callRoute(onboardingGet, undefined, opts));
}

export function recordOnboardingStep(
  deps: ApiDeps,
  step: OnboardingStepId,
  outcome: 'done' | 'skipped',
): Promise<Outcome<OnboardingView>> {
  return call(deps, (opts) =>
    callRoute(onboardingRecordStep, { params: { step }, body: { outcome } }, opts),
  );
}
