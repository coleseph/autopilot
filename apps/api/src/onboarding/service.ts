import { currentOrigin } from '@autopilot/observability';
import { AppError, type OnboardingStepId, type OnboardingView } from '@autopilot/contracts';
import {
  StepNotAllowedError,
  assertCanRecord,
  buildView,
  dueSteps,
  isOnboardingStep,
  wentPast,
  type OnboardingStep,
  type StepOutcome,
} from '@autopilot/core';
import { enqueueOnboardingMatches, onboardingSteps, type Tx } from '@autopilot/db';
import { eq } from 'drizzle-orm';
import type { UserTx } from '../deps';
import type { AiConsentService } from '../ai-consent/types';
import type { AnswersService } from '../answers/types';
import { firstRunDone, reachedMoments, stepChecks, type StepCheck } from './checks';

/** Steps whose card is the work itself: the server ticks them once their check holds. */
const SERVER_TICKED = [
  'resume',
  'fact_review',
  'standard_questions',
  'autonomy',
  'inbox',
  'extension',
] as const satisfies readonly OnboardingStep[];
import type { OnboardingService } from './types';

const db = (tx: UserTx): Tx => tx as Tx;

async function outcomes(
  tx: Tx,
  userId: string,
  consent: Pick<AiConsentService, 'status'>,
  checks: Partial<Record<OnboardingStep, StepCheck>>,
): Promise<Map<OnboardingStep, StepOutcome>> {
  const rows = await tx
    .select({ step: onboardingSteps.step, outcome: onboardingSteps.outcome })
    .from(onboardingSteps)
    .where(eq(onboardingSteps.userId, userId));
  const out = new Map<OnboardingStep, StepOutcome>();
  for (const r of rows)
    if (isOnboardingStep(r.step) && (r.outcome === 'done' || r.outcome === 'skipped'))
      out.set(r.step, r.outcome);
  const stored = [...out.keys()];
  // ai_consent is never stored here (T-924): it is done once the user has answered the current
  // disclosure, Allow or Not now alike, or when the account is already past it (D6: existing
  // accounts get the sign-in sheet instead, so they are not pushed back in the stepper).
  if (!out.has('ai_consent')) {
    if (wentPast(out.keys(), 'ai_consent') || !(await consent.status(tx, userId)).ask)
      out.set('ai_consent', 'done');
  }
  // send_approval (T-955) joined the line after accounts existed. An account already past it is not
  // pushed back: those people get the one-time ask through /v1/auth/me instead (design D4).
  if (!out.has('send_approval') && wentPast(out.keys(), 'send_approval'))
    out.set('send_approval', 'done');
  // targets moved to the front of the line (T-853 D2). An account that went past its old place one
  // step at a time is not pushed back to it; it can still set its place on Profiles. Only stored
  // steps count: the AI answer above is not a step that was passed.
  if (!out.has('targets') && wentPast(stored, 'targets')) out.set('targets', 'done');
  // The first jobs are shown, not pressed (T-853 D1): the server ticks them once the run has finished.
  if (!out.has('first_results') && (await firstRunDone(tx, userId)))
    out.set('first_results', 'done');
  // Done in place, so ticked by the server when the data is there (T-853 part 3), never by a press.
  // Last, so that data never counts as passing the AI question above.
  for (const step of SERVER_TICKED) {
    const check = checks[step];
    if (!out.has(step) && check !== undefined && (await check(tx, userId))) out.set(step, 'done');
  }
  return out;
}

export function createOnboardingService(deps: {
  answers: Pick<AnswersService, 'selfIdComplete'>;
  aiConsent: Pick<AiConsentService, 'status'>;
}): OnboardingService {
  const checks = stepChecks(deps.answers);
  const view = async (tx: Tx, userId: string): Promise<OnboardingView> => {
    const v = buildView(await outcomes(tx, userId, deps.aiConsent, checks));
    return { ...v, due: dueSteps(v, await reachedMoments(tx, userId)) };
  };

  return {
    get: (tx, userId) => view(db(tx), userId),

    async record(utx, userId, stepId: OnboardingStepId, outcome) {
      const tx = db(utx);
      // The answer is given through /v1/ai-consent, never recorded as a stepper outcome.
      if (stepId === 'ai_consent') throw new AppError('conflict', 'answered_elsewhere');
      const current = await outcomes(tx, userId, deps.aiConsent, checks);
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
