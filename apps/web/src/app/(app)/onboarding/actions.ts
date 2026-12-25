'use server';

import type { ActionResult } from '@autopilot/ui';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { recordOnboardingStep, type ApiDeps } from '../../../lib/onboarding-api.js';
import { FAILURE_TEXT, parseStep, stepFailureText } from '../../../lib/onboarding-view.js';
import { requireSession } from '../../../lib/session.js';
import { serverDeps } from '../../../lib/server-api.js';

async function deps(): Promise<ApiDeps> {
  return await serverDeps();
}

const failed = (reason: string): ActionResult => ({
  ok: false,
  message: Object.hasOwn(FAILURE_TEXT, reason)
    ? FAILURE_TEXT[reason as keyof typeof FAILURE_TEXT]
    : FAILURE_TEXT.unavailable,
});

/**
 * Records the current step as done or skipped; the API checks the step is allowed and ready. The
 * result shows inline and the stepper is re-read, so there is no redirect and the scroll position
 * stays. Finishing the last step leaves for Today, which is the point of the flow.
 */
export async function recordStepAction(
  _previous: ActionResult,
  form: FormData,
): Promise<ActionResult> {
  await requireSession();
  const step = parseStep(form.get('step'));
  const outcome = form.get('outcome');
  if (step === undefined || (outcome !== 'done' && outcome !== 'skipped')) {
    return failed('invalid');
  }
  const res = await recordOnboardingStep(await deps(), step, outcome);
  if (!res.ok) return { ok: false, message: stepFailureText(step, res.reason) };
  if (res.value.complete) redirect('/');
  revalidatePath('/onboarding');
  return { ok: true, message: outcome === 'done' ? 'Step saved.' : 'Step skipped.' };
}
