/**
 * Server-side calls for the first-login stepper (T-208). The calls live in
 * `@autopilot/app-client/onboarding`; web supplies its cookie transport through `call()`. The API
 * owns the resume position and checks each step's precondition before it records `done`.
 */
import type { OnboardingStepId, OnboardingView } from '@autopilot/contracts';
import * as api from '@autopilot/app-client/onboarding';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type ApiDeps = SupportApiDeps;

export function loadOnboarding(deps: ApiDeps): Promise<Outcome<OnboardingView>> {
  return api.loadOnboarding((fn) => call(deps, fn));
}

export function recordOnboardingStep(
  deps: ApiDeps,
  step: OnboardingStepId,
  outcome: 'done' | 'skipped',
): Promise<Outcome<OnboardingView>> {
  return api.recordOnboardingStep((fn) => call(deps, fn), step, outcome);
}
