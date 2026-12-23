'use server';

import type { ActionResult } from '@autopilot/ui';
import { revalidatePath } from 'next/cache';
import { requireSession } from '../../../../lib/session.js';
import { getReviewSource } from '../../../../review/source.js';
import { applyEdit, buildReviewView } from '../../../../review/view.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function field(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === 'string' ? v : '';
}

const NOT_FOUND = 'That application could not be found.';
const fail = (message: string): ActionResult => ({ ok: false, summary: [message] });
const done = (id: string, message: string): ActionResult => {
  revalidatePath(`/review/${id}`);
  return { ok: true, message };
};

/** The application id from the form, or null when it is not a uuid (nothing is read or written). */
function idOf(form: FormData): string | null {
  const id = field(form, 'applicationId');
  return UUID.test(id) ? id : null;
}

/** Re-checks the edited line with the provenance validator; saves only if nothing blocks. */
export async function editBulletAction(
  _previous: ActionResult,
  form: FormData,
): Promise<ActionResult> {
  await requireSession();
  const id = idOf(form);
  if (id === null) return fail(NOT_FOUND);
  const source = getReviewSource();
  const data = await source.load(id);
  if (!data) return fail(NOT_FOUND);
  const result = applyEdit(data, field(form, 'path'), field(form, 'text'));
  if (!result.ok)
    return fail('That edit was not saved. A line must stay backed by your own facts.');
  await source.saveEdit(id, result.data);
  return done(id, 'Saved. Your edit passed the source check.');
}

export async function approveAction(
  _previous: ActionResult,
  form: FormData,
): Promise<ActionResult> {
  await requireSession();
  const id = idOf(form);
  if (id === null) return fail(NOT_FOUND);
  const source = getReviewSource();
  const data = await source.load(id);
  if (!data) return fail(NOT_FOUND);
  // Server-side gate: the disabled button is not the control (T-403 AC 1, first cover letter).
  if (!buildReviewView(data).canApprove)
    return fail('This application is not ready to approve yet.');
  await source.approve(id);
  return done(id, 'Approved. It will open in the extension for you to submit.');
}

export async function skipAction(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  await requireSession();
  const id = idOf(form);
  if (id === null) return fail(NOT_FOUND);
  await getReviewSource().skip(id);
  return done(id, 'Skipped. You can find it again under Applications.');
}

/** Records approval of the first cover letter for the profile; Approve stays off until then. */
export async function approveCoverAction(
  _previous: ActionResult,
  form: FormData,
): Promise<ActionResult> {
  await requireSession();
  const id = idOf(form);
  if (id === null) return fail(NOT_FOUND);
  const source = getReviewSource();
  const data = await source.load(id);
  if (!data?.coverLetter) return fail(NOT_FOUND);
  await source.approveCoverTemplate(id);
  return done(id, 'Cover letter approved. Later letters for this profile will not ask again.');
}
