'use server';

import { redirect } from 'next/navigation';
import { requireSession } from '../../../../lib/session.js';
import { getReviewSource } from '../../../../review/source.js';
import { applyEdit, buildReviewView } from '../../../../review/view.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function field(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === 'string' ? v : '';
}

function idOf(form: FormData): string {
  const id = field(form, 'applicationId');
  if (!UUID.test(id)) redirect('/review/invalid');
  return id;
}

const back = (id: string, query: string): never => redirect(`/review/${id}?${query}`);

/** Re-checks the edited line with the provenance validator; saves only if nothing blocks. */
export async function editBulletAction(form: FormData): Promise<void> {
  await requireSession();
  const id = idOf(form);
  const source = getReviewSource();
  const data = await source.load(id);
  if (!data) return back(id, 'error=not_found');
  const path = field(form, 'path');
  const result = applyEdit(data, path, field(form, 'text'));
  if (!result.ok) {
    const first = result.issues[0]?.code ?? result.reason;
    return back(id, `error=edit&why=${encodeURIComponent(first)}&at=${encodeURIComponent(path)}`);
  }
  await source.saveEdit(id, result.data);
  return back(id, 'notice=saved');
}

export async function approveAction(form: FormData): Promise<void> {
  await requireSession();
  const id = idOf(form);
  const source = getReviewSource();
  const data = await source.load(id);
  if (!data) return back(id, 'error=not_found');
  // Server-side gate: the disabled button is not the control (T-403 AC 1, first cover letter).
  if (!buildReviewView(data).canApprove) return back(id, 'error=not_ready');
  await source.approve(id);
  return back(id, 'notice=approved');
}

export async function skipAction(form: FormData): Promise<void> {
  await requireSession();
  const id = idOf(form);
  await getReviewSource().skip(id);
  return back(id, 'notice=skipped');
}

/** Records approval of the first cover letter for the profile; Approve stays off until then. */
export async function approveCoverAction(form: FormData): Promise<void> {
  await requireSession();
  const id = idOf(form);
  const source = getReviewSource();
  const data = await source.load(id);
  if (!data?.coverLetter) return back(id, 'error=not_found');
  await source.approveCoverTemplate(id);
  return back(id, 'notice=cover_approved');
}
