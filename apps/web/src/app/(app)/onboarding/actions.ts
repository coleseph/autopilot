'use server';

import type { ActionResult } from '@autopilot/ui';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { loadOnboarding, recordOnboardingStep, type ApiDeps } from '../../../lib/onboarding-api.js';
import { parseStart, startPreferences, START_CARD_STEPS } from '../../../lib/onboarding-start.js';
import {
  createProfile,
  loadPreferences,
  loadProfiles,
  saveTitles,
  savePreferences,
} from '../../../lib/profiles-api.js';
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

function back(code: string, search: string): never {
  redirect(
    `/onboarding?start=${code}${search === '' ? '' : `&tq=${encodeURIComponent(search)}`}#start`,
  );
}

/**
 * The one start card (T-853 D3): makes or finds the default profile, saves the titles and, when the
 * place step is still open, the place; then records the open start steps in order. Each record runs
 * its own server check, so a save that stopped half way is finished by pressing again, and no step
 * is ticked whose data is missing. The place goes by POST and never into the address.
 */
export async function saveStartAction(form: FormData): Promise<void> {
  await requireSession();
  const tq = form.get('tq');
  const search = (typeof tq === 'string' ? tq : '').slice(0, 100);
  const deps = await serverDeps();
  const view = await loadOnboarding(deps);
  if (!view.ok) back('unavailable', search);
  const status = new Map(view.value.steps.map((s) => [s.id, s.status]));
  const placeOpen = status.get('targets') !== 'done';
  const parsed = parseStart(form, { title: status.get('titles') !== 'done', place: placeOpen });
  if (!parsed.ok) back(parsed.error, search);
  const input = parsed.input;

  const profiles = await loadProfiles(deps, false);
  if (!profiles.ok) back('unavailable', search);
  const active = profiles.value.filter((p) => p.archivedAt === null);
  let profile = active.find((p) => p.isDefault) ?? active[0];
  if (profile === undefined) {
    const made = await createProfile(deps, { name: input.firstTitle || 'My search' });
    if (!made.ok) back('unavailable', search);
    profile = made.value;
  }
  const have = profile.titles.map((t) => t.titleId);
  const added = input.titleIds.filter((id) => !have.includes(id));
  if (added.length > 0) {
    const titled = await saveTitles(deps, profile.id, [...have, ...added]);
    if (!titled.ok) back('unavailable', search);
  }
  if (placeOpen) {
    // Keep what sign-up saved (T-869): only the place and the work modes change.
    const current = await loadPreferences(deps, profile.id);
    if (!current.ok) back('unavailable', search);
    const placed = await savePreferences(deps, profile.id, startPreferences(input, current.value));
    if (!placed.ok) back('unavailable', search);
  }
  for (const step of START_CARD_STEPS) {
    if (status.get(step) === 'done') continue;
    const rec = await recordOnboardingStep(deps, step, 'done');
    if (!rec.ok) back('unavailable', search);
  }
  redirect('/onboarding?start=saved#first-jobs');
}
