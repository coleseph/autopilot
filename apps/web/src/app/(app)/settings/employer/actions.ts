'use server';

import { bodyFor, type EmployerChange } from '@autopilot/app-client/current-employer';
import { EmployerChoice } from '@autopilot/contracts';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { loadCurrentEmployer, saveCurrentEmployer } from '../../../../lib/current-employer-api.js';
import { requireSession } from '../../../../lib/session.js';
import { serverDeps } from '../../../../lib/server-api.js';
import { redeemStepUp } from '../../../../lib/step-up.js';
import { startStepUp } from '../../../../lib/support-api.js';

const PAGE = '/settings/employer';
/** Where the question may send the person on afterwards; anything else stays here. */
const RETURNS = ['/settings/employer', '/settings/sending', '/onboarding'] as const;

const text = (form: FormData, key: string): string => {
  const v = form.get(key);
  return typeof v === 'string' ? v.trim() : '';
};

function returnTo(form: FormData): string {
  const v = text(form, 'returnTo');
  return (RETURNS as readonly string[]).includes(v) ? v : PAGE;
}

/** The change a form asks for. Names are typed only for an add, and positions are never names. */
function changeOf(form: FormData): EmployerChange | undefined {
  const kind = text(form, 'kind');
  if (kind === 'none') return { kind: 'none' };
  const answer = text(form, 'answer');
  const index = /^[0-9]{1,2}$/.test(text(form, 'index')) ? Number(text(form, 'index')) : -1;
  if (kind === 'remove' && index >= 0) return { kind: 'remove', index };
  const choice = EmployerChoice.safeParse(answer);
  if (!choice.success) return undefined;
  if (kind === 'add') return { kind: 'add', name: text(form, 'name'), answer: choice.data };
  if (kind === 'answer' && index >= 0) return { kind: 'answer', index, answer: choice.data };
  return undefined;
}

/** The query that names the change a step-up prompt will resume: kind, position and answer, never a name. */
function resumeQuery(form: FormData): string {
  const q = new URLSearchParams({ stepup: text(form, 'kind') });
  for (const key of ['index', 'answer'] as const) {
    const v = text(form, key);
    if (v !== '') q.set(key, v);
  }
  return q.toString();
}

/** Sends a code to the visitor's authenticator, then shows the code box for the same change. */
export async function requestEmployerCodeAction(form: FormData): Promise<void> {
  await requireSession();
  const res = await startStepUp(await serverDeps());
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  redirect(`${PAGE}?${resumeQuery(form)}&challenge=${encodeURIComponent(res.value.challengeId)}`);
}

/**
 * Saves one change. The plain save covers the first answer and anything that only keeps or adds an
 * exclusion; when the API says the change would allow an excluded employer, the visitor is sent to
 * the step-up prompt for the same change and submits it again with the code (the API decides).
 */
export async function saveEmployerAction(form: FormData): Promise<void> {
  await requireSession();
  const change = changeOf(form);
  const back = returnTo(form);
  if (change === undefined) redirect(`${PAGE}?error=invalid`);
  const deps = await serverDeps();
  const view = await loadCurrentEmployer(deps);
  if (!view.ok) redirect(`${PAGE}?error=${view.reason}`);
  const body = bodyFor(view.value, change, 'web');
  if (body === undefined) redirect(`${PAGE}?error=invalid`);
  const stepUp = await redeemStepUp(form, deps, PAGE);
  const res = await saveCurrentEmployer(deps, body, stepUp === '' ? null : stepUp);
  if (!res.ok) {
    if (res.reason === 'step_up_required') redirect(`${PAGE}?${resumeQuery(form)}`);
    redirect(`${PAGE}?error=${res.reason}`);
  }
  if (res.value === 'needs_step_up') redirect(`${PAGE}?${resumeQuery(form)}`);
  revalidatePath('/', 'layout');
  redirect(back === PAGE ? `${PAGE}?saved=1` : back);
}
