'use server';

import { redirect } from 'next/navigation';
import { NOT_MANUAL, revealCopyField } from '../../../../../lib/copy-sheet-api.js';
import { UUID } from '../../../../../lib/copy-sheet-view.js';
import type { FailureReason } from '../../../../../lib/support-api.js';
import { redeemStepUp } from '../../../../../lib/step-up.js';
import { requireSession } from '../../../../../lib/session.js';
import { serverDeps } from '../../../../../lib/server-api.js';
import { startStepUp } from '../../../../../lib/support-api.js';

const text = (form: FormData, key: string): string => {
  const v = form.get(key);
  return typeof v === 'string' ? v.trim() : '';
};

/** The reveal page of one hidden answer; both ids are checked before they go into a path. */
function fieldPage(form: FormData): string {
  const app = text(form, 'applicationId');
  const field = text(form, 'fieldId');
  if (!UUID.test(app) || !UUID.test(field)) redirect('/applications');
  return `/applications/${app}/copy/${field}`;
}

/** Sends a code to the user's authenticator, then shows the code box on the reveal page. */
export async function requestFieldCodeAction(form: FormData): Promise<void> {
  await requireSession();
  const page = fieldPage(form);
  const res = await startStepUp(await serverDeps());
  if (!res.ok) redirect(`${page}?error=${res.reason}`);
  redirect(`${page}?challenge=${encodeURIComponent(res.value.challengeId)}`);
}

/** Checks the code and sets the step-up cookie, then returns to the reveal page. Nothing is read here. */
export async function verifyFieldCodeAction(form: FormData): Promise<void> {
  await requireSession();
  const page = fieldPage(form);
  if (!/^\d{6}$/.test(text(form, 'code')) || text(form, 'challenge') === '')
    redirect(`${page}?error=invalid`);
  await redeemStepUp(form, await serverDeps(), page);
  redirect(page);
}

export type RevealResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly reason: FailureReason | typeof NOT_MANUAL };

/**
 * Reads one hidden answer when the person taps "Show" (T-732 §4). A POST, never part of a page
 * render: the value travels only in this action's response into component state, so it is not in
 * the document, a reload or prefetch does not spend the reveal budget, and each audited
 * `answers.s3.view` is a deliberate tap.
 */
export async function revealFieldAction(
  applicationId: string,
  fieldId: string,
): Promise<RevealResult> {
  await requireSession();
  if (!UUID.test(applicationId) || !UUID.test(fieldId)) return { ok: false, reason: 'invalid' };
  const res = await revealCopyField(await serverDeps(), applicationId, fieldId);
  if (!res.ok) return res;
  if (res.value === NOT_MANUAL) return { ok: false, reason: NOT_MANUAL };
  return { ok: true, value: res.value.value };
}
