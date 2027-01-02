import { z } from 'zod';
import { strict } from '../common';
import { defineContract, withMobile, type AuthPolicy } from '../route';

/** First-login onboarding progress (T-208, docs/plan/07_UX_SPEC.md section 1; order T-853). The server owns the resume position. */
const AUTH_WEB: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };

export const OnboardingStepId = z.enum([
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
export type OnboardingStepId = z.infer<typeof OnboardingStepId>;

export const OnboardingView = z.object({
  steps: z.array(
    z.object({
      id: OnboardingStepId,
      label: z.string(),
      skippable: z.boolean(),
      status: z.enum(['done', 'skipped', 'current', 'upcoming']),
    }),
  ),
  currentStep: OnboardingStepId.nullable(),
  complete: z.boolean(),
  /** Later steps whose moment has come (an application was prepared or is about to go), T-853 D4. */
  due: z.array(OnboardingStepId).default([]),
});
/** The input shape, so a view without `due` (older servers, fakes) is still one; read it as `due ?? []`. */
export type OnboardingView = z.input<typeof OnboardingView>;

export const onboardingGet = defineContract({
  id: 'onboarding.get',
  method: 'GET',
  path: '/v1/onboarding',
  response: OnboardingView,
  auth: withMobile(AUTH_WEB),
});

/** Records a step's outcome. Only the current or an earlier step can be recorded; only skippable steps can be skipped. */
export const onboardingRecordStep = defineContract({
  id: 'onboarding.recordStep',
  method: 'POST',
  path: '/v1/onboarding/steps/:step',
  params: strict({ step: OnboardingStepId }),
  body: strict({ outcome: z.enum(['done', 'skipped']) }),
  response: OnboardingView,
  auth: withMobile(AUTH_WEB),
});
