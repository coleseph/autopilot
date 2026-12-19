'use server';

import { redirect } from 'next/navigation';
import { recordOnboardingStep, type ApiDeps } from '../../../lib/onboarding-api.js';
import { parseStep } from '../../../lib/onboarding-view.js';
import { requireSession } from '../../../lib/session.js';
import { serverDeps } from '../../../lib/server-api.js';

const PAGE = '/onboarding';

async function deps(): Promise<ApiDeps> {
  return await serverDeps();
}

/** Records the current step as done or skipped; the API checks the step is allowed and ready. */
export async function recordStepAction(form: FormData): Promise<void> {
  await requireSession();
  const step = parseStep(form.get('step'));
  const outcome = form.get('outcome');
  if (step === undefined || (outcome !== 'done' && outcome !== 'skipped')) {
    redirect(`${PAGE}?error=invalid`);
  }
  const res = await recordOnboardingStep(await deps(), step, outcome);
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  redirect(res.value.complete ? '/' : PAGE);
}
