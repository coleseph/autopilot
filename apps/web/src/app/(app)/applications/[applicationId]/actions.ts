'use server';

import { WITHDRAW_TEXT, WITHDRAWN } from '@autopilot/app-client/applications';
import type { ActionResult } from '@autopilot/ui';
import { revalidatePath } from 'next/cache';
import { requireSession } from '../../../../lib/session.js';
import { getPipelineSource } from '../../../../pipeline/source.js';
import { isApplicationId } from '../../../../pipeline/view.js';

/** Takes back an application sent in the app: the employer's copy closes with it (T-969). */
export async function withdrawAction(
  _previous: ActionResult,
  form: FormData,
): Promise<ActionResult> {
  await requireSession();
  const id = form.get('applicationId');
  if (!isApplicationId(id)) return { ok: false, summary: [WITHDRAW_TEXT.state] };
  const out = await getPipelineSource().withdraw(id);
  if (out === null) return { ok: false, summary: [WITHDRAW_TEXT.unavailable] };
  if (!out.ok) return { ok: false, summary: [WITHDRAW_TEXT.state] };
  revalidatePath(`/applications/${id}`);
  return { ok: true, message: WITHDRAWN };
}
