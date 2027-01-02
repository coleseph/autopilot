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
  updateProfile,
} from '../../../lib/profiles-api.js';
import { FAILURE_TEXT, parseStep, stepFailureText } from '../../../lib/onboarding-view.js';
import { patchFact, startImport } from '../../../lib/experience-api.js';
import { RESUME_MAX_BYTES, resumeType } from '../../../lib/resume-import-view.js';
import { requireSession } from '../../../lib/session.js';
import { serverDeps } from '../../../lib/server-api.js';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

function toCard(card: 'resume' | 'facts', query: string): never {
  redirect(`/onboarding?${query}#${card}`);
}

/**
 * The resume card (T-853 part 3): the same import as Experience, coming back here. The server ticks
 * the step once the import has been read to the end; this action records nothing itself.
 */
export async function onboardingImportAction(form: FormData): Promise<void> {
  await requireSession();
  const file = form.get('resume');
  if (!(file instanceof File) || file.size === 0 || file.size > RESUME_MAX_BYTES)
    toCard('resume', 'resume=import_type');
  const type = resumeType(file.name);
  if (type === null) toCard('resume', 'resume=import_type');
  const res = await startImport(await deps(), {
    filename: file.name,
    contentType: type.contentType,
    bytes: new Uint8Array(await file.arrayBuffer()),
  });
  if (!res.ok) toCard('resume', `resume=${res.reason}`);
  if (res.value.status === 'not_clean') toCard('resume', 'resume=import_not_clean');
  if (res.value.status === 'still_checking') toCard('resume', 'resume=import_checking');
  toCard('resume', `import=${res.value.importId}`);
}

/** Confirm a fact, or set it never to be used, from the review card; one switch per button. */
export async function onboardingFactAction(form: FormData): Promise<void> {
  await requireSession();
  const id = form.get('factId');
  const flag = form.get('flag');
  if (typeof id !== 'string' || !ID.test(id) || (flag !== 'verified' && flag !== 'neverUse'))
    toCard('facts', 'facts=invalid');
  const res = await patchFact(await deps(), id, { [flag]: true });
  if (!res.ok) toCard('facts', `facts=${res.reason}`);
  toCard('facts', `facts=${flag === 'verified' ? 'verified' : 'never'}`);
}

/** The pace card: saves One-tap or Manual on the default profile; the server then ticks the step. */
export async function onboardingPaceAction(
  _previous: ActionResult,
  form: FormData,
): Promise<ActionResult> {
  await requireSession();
  const autonomy = form.get('autonomy');
  if (autonomy !== 'one_tap' && autonomy !== 'manual') return failed('invalid');
  const d = await deps();
  const list = await loadProfiles(d, false);
  if (!list.ok) return failed(list.reason);
  const active = list.value.filter((p) => p.archivedAt === null);
  const p = active.find((x) => x.isDefault) ?? active[0];
  if (p === undefined) return failed('not_found');
  const res = await updateProfile(d, p.id, {
    name: p.name,
    autonomy,
    dailyCap: p.dailyCap,
    weeklyCap: p.weeklyCap,
    fitThreshold: p.fitThreshold,
    contactEmailOverride: p.contactEmailOverride,
  });
  if (!res.ok) return failed(res.reason);
  revalidatePath('/onboarding');
  return { ok: true, message: 'Saved. You can change your pace on your profile any time.' };
}
