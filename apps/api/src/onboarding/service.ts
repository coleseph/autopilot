import { currentOrigin } from '@autopilot/observability';
import { AppError, type OnboardingStepId, type OnboardingView } from '@autopilot/contracts';
import {
  ONBOARDING_STEPS,
  StepNotAllowedError,
  assertCanRecord,
  buildView,
  isOnboardingStep,
  type OnboardingStep,
  type StepOutcome,
} from '@autopilot/core';
import {
  enqueueOnboardingMatches,
  onboardingSteps,
  profilePreferences,
  profiles,
  type Tx,
} from '@autopilot/db';
import { and, eq, isNull } from 'drizzle-orm';
import type { UserTx } from '../deps';
import type { AiConsentService } from '../ai-consent/types';
import type { AnswersService } from '../answers/types';
import type { OnboardingService } from './types';

const db = (tx: UserTx): Tx => tx as Tx;

async function outcomes(
  tx: Tx,
  userId: string,
  consent: Pick<AiConsentService, 'status'>,
): Promise<Map<OnboardingStep, StepOutcome>> {
  const rows = await tx
    .select({ step: onboardingSteps.step, outcome: onboardingSteps.outcome })
    .from(onboardingSteps)
    .where(eq(onboardingSteps.userId, userId));
  const out = new Map<OnboardingStep, StepOutcome>();
  for (const r of rows)
    if (isOnboardingStep(r.step) && (r.outcome === 'done' || r.outcome === 'skipped'))
      out.set(r.step, r.outcome);
  // ai_consent is never stored here (T-924): it is done once the user has answered the current
  // disclosure, Allow or Not now alike, or when the account is already past it (D6: existing
  // accounts get the sign-in sheet instead, so they are not pushed back in the stepper).
  if (!out.has('ai_consent')) {
    const pastIt = [...out.keys()].some(
      (k) => ONBOARDING_STEPS.indexOf(k) > ONBOARDING_STEPS.indexOf('ai_consent'),
    );
    if (pastIt || !(await consent.status(tx, userId)).ask) out.set('ai_consent', 'done');
  }
  // send_approval (T-955) joined the line after accounts existed. An account already past it is not
  // pushed back: those people get the one-time ask through /v1/auth/me instead (design D4).
  if (!out.has('send_approval')) {
    const idx = ONBOARDING_STEPS.indexOf('send_approval');
    if ([...out.keys()].some((k) => ONBOARDING_STEPS.indexOf(k) > idx)) {
      out.set('send_approval', 'done');
    }
  }
  return out;
}

/**
 * Preconditions the server can check before it records `done`. Steps not listed here depend on
 * work the user does outside this API (installing the extension) and are trusted.
 */
function preconditions(answers: Pick<AnswersService, 'selfIdComplete'>) {
  const checks: Partial<Record<OnboardingStep, (tx: Tx, userId: string) => Promise<boolean>>> = {
    profile: async (tx, userId) =>
      (
        await tx
          .select({ id: profiles.id })
          .from(profiles)
          .where(and(eq(profiles.userId, userId), isNull(profiles.archivedAt)))
          .limit(1)
      ).length > 0,
    targets: async (tx, userId) =>
      (
        await tx
          .select({ id: profilePreferences.id })
          .from(profilePreferences)
          .where(eq(profilePreferences.userId, userId))
          .limit(1)
      ).length > 0,
    // Every self-ID question must be answered, "I don't wish to answer" included (T-206 AC 1).
    standard_questions: (tx, userId) => answers.selfIdComplete(tx, userId),
  };
  return checks;
}

export function createOnboardingService(deps: {
  answers: Pick<AnswersService, 'selfIdComplete'>;
  aiConsent: Pick<AiConsentService, 'status'>;
}): OnboardingService {
  const checks = preconditions(deps.answers);
  const view = async (tx: Tx, userId: string): Promise<OnboardingView> =>
    buildView(await outcomes(tx, userId, deps.aiConsent));

  return {
    get: (tx, userId) => view(db(tx), userId),

    async record(utx, userId, stepId: OnboardingStepId, outcome) {
      const tx = db(utx);
      // The answer is given through /v1/ai-consent, never recorded as a stepper outcome.
      if (stepId === 'ai_consent') throw new AppError('conflict', 'answered_elsewhere');
      const current = await outcomes(tx, userId, deps.aiConsent);
      try {
        assertCanRecord(current, stepId, outcome);
      } catch (e) {
        if (e instanceof StepNotAllowedError) throw new AppError('conflict', e.reason);
        throw e;
      }
      if (outcome === 'done') {
        const check = checks[stepId];
        if (check !== undefined && !(await check(tx, userId)))
          throw new AppError('conflict', `precondition_unmet:${stepId}`, [
            { path: 'step', code: 'precondition_unmet' },
          ]);
      }
      await tx
        .insert(onboardingSteps)
        .values({ userId, step: stepId, outcome })
        .onConflictDoUpdate({
          target: [onboardingSteps.userId, onboardingSteps.step],
          set: { outcome, completedAt: new Date() },
        });
      // T-705 D2: the first results must not wait for the fan-out. Once per profile ever (key).
      if (stepId === 'targets' && outcome === 'done')
        await enqueueOnboardingMatches(tx, userId, currentOrigin());
      return view(tx, userId);
    },
  };
}
