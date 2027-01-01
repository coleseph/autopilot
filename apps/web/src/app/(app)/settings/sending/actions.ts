'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { loadCurrentEmployer } from '../../../../lib/current-employer-api.js';
import { recordOnboardingStep } from '../../../../lib/onboarding-api.js';
import {
  grantSendApproval,
  loadSendApproval,
  narrowSendApproval,
  withdrawSendApproval,
} from '../../../../lib/send-approval-api.js';
import {
  editKind,
  isSendingOn,
  parseSendForm,
  safeSendReturn,
  stepUpAddress,
} from '../../../../lib/send-approval-view.js';
import { requireSession } from '../../../../lib/session.js';
import { serverDeps } from '../../../../lib/server-api.js';
import { redeemStepUp } from '../../../../lib/step-up.js';
import { startStepUp } from '../../../../lib/support-api.js';

const PAGE = '/settings/sending';

/**
 * T-998: automatic sending is never turned on before the person has said who they work for now. Asked
 * here once, ahead of the step-up, and the send gate refuses the send anyway if this were skipped.
 * A failed read counts as not answered.
 */
async function askEmployerFirst(back: string): Promise<void> {
  const view = await loadCurrentEmployer(await serverDeps());
  if (!view.ok || !view.value.answered) redirect(`/settings/employer?returnTo=${back}&ask=1`);
}

/** Sends a code to the visitor's authenticator, then shows the code box with the same scope carried along. */
export async function sendCodeAction(form: FormData): Promise<void> {
  await requireSession();
  const parsed = parseSendForm(form);
  const back = safeSendReturn(form.get('returnTo'));
  if (parsed === undefined) redirect(`${back}?error=invalid`);
  await askEmployerFirst(back);
  const res = await startStepUp(await serverDeps());
  if (!res.ok) redirect(`${back}?error=${res.reason}`);
  redirect(stepUpAddress(parsed.back, parsed.version, parsed.scope, res.value.challengeId));
}

/**
 * Saves the scope. Turning sending on or widening it is a grant and needs a step-up; a pure
 * narrowing is a narrow and does not; the same scope changes nothing. The API makes the same
 * comparison, so a client that picks the wrong call is refused, not trusted.
 */
export async function saveSendApprovalAction(form: FormData): Promise<void> {
  await requireSession();
  const parsed = parseSendForm(form);
  const back = safeSendReturn(form.get('returnTo'));
  if (parsed === undefined) redirect(`${back}?error=invalid`);
  const deps = await serverDeps();
  const current = await loadSendApproval(deps);
  if (!current.ok) redirect(`${back}?error=${current.reason}`);
  const kind = editKind(current.value, parsed.scope);
  if (kind === 'unchanged') redirect(`${back}?sending=unchanged`);
  if (kind === 'narrow') {
    const res = await narrowSendApproval(deps, parsed.scope);
    if (!res.ok) redirect(`${back}?error=${res.reason}`);
    if (res.value === 'stale') redirect(`${back}?error=limit_reached`);
    revalidatePath('/', 'layout');
    redirect(`${back}?sending=narrowed`);
  }
  await askEmployerFirst(back);
  const res = await grantSendApproval(
    deps,
    parsed.version,
    parsed.scope,
    await redeemStepUp(form, deps, back),
  );
  if (!res.ok) {
    if (res.reason === 'step_up_required') {
      redirect(stepUpAddress(parsed.back, parsed.version, parsed.scope));
    }
    redirect(`${back}?error=${res.reason}`);
  }
  if (res.value === 'stale') redirect(`${back}?error=limit_reached`);
  if (back === '/onboarding') {
    const step = await recordOnboardingStep(deps, 'send_approval', 'done');
    if (!step.ok) redirect(`${back}?error=${step.reason}`);
  }
  revalidatePath('/', 'layout');
  redirect(`${back}?sending=granted`);
}

/** The one stop button. Nothing active already means it is off, which is the result the person wanted. */
export async function stopSendingAction(): Promise<void> {
  await requireSession();
  const res = await withdrawSendApproval(await serverDeps());
  if (!res.ok && res.reason !== 'not_found') redirect(`${PAGE}?error=${res.reason}`);
  revalidatePath('/', 'layout');
  redirect(`${PAGE}?sending=withdrawn`);
}

/**
 * "Show me each one first", from the onboarding step. Choosing it is simply having no approval (D14):
 * an approval that was on is stopped, then the step is recorded.
 */
export async function reviewFirstAction(): Promise<void> {
  await requireSession();
  const deps = await serverDeps();
  const current = await loadSendApproval(deps);
  if (!current.ok) redirect(`/onboarding?error=${current.reason}`);
  if (isSendingOn(current.value)) {
    const stopped = await withdrawSendApproval(deps);
    if (!stopped.ok && stopped.reason !== 'not_found')
      redirect(`/onboarding?error=${stopped.reason}`);
  }
  const step = await recordOnboardingStep(deps, 'send_approval', 'done');
  if (!step.ok) redirect(`/onboarding?error=${step.reason}`);
  revalidatePath('/', 'layout');
  redirect('/onboarding?sending=review_first');
}
