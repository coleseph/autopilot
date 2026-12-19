import type { OnboardingStepId, OnboardingView } from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); kept structural to avoid an import cycle with deps.ts. */
type UserTx = object;

/** The seam routes use; tests inject a fake, production uses createOnboardingService. */
export interface OnboardingService {
  get(tx: UserTx, userId: string): Promise<OnboardingView>;
  record(
    tx: UserTx,
    userId: string,
    step: OnboardingStepId,
    outcome: 'done' | 'skipped',
  ): Promise<OnboardingView>;
}
