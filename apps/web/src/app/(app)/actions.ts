'use server';

import { NeedsYouAction } from '@autopilot/contracts';
import type { ActionResult } from '@autopilot/ui';
import { revalidatePath } from 'next/cache';
import { resolveNeedsYou, type ApiDeps } from '../../lib/needs-you-api.js';
import { answerFromForm, mappingFromForm } from '../../lib/needs-you-form.js';
import { OUTCOME_TEXT, RESOLVE_FAILURE_TEXT } from '../../lib/needs-you-view.js';
import { requireSession } from '../../lib/session.js';
import { serverDeps } from '../../lib/server-api.js';

const PAGE = '/';
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function deps(): Promise<ApiDeps> {
  return await serverDeps();
}

const text = (form: FormData, key: string): string => {
  const v = form.get(key);
  return typeof v === 'string' ? v.trim() : '';
};

/** Resolves one needs-you item (T-410): answer it (save or use once), mark it done, or withdraw. */
export async function resolveNeedsYouAction(
  _previous: ActionResult,
  form: FormData,
): Promise<ActionResult> {
  await requireSession();
  const itemId = text(form, 'itemId');
  const action = NeedsYouAction.safeParse(text(form, 'action'));
  const answer = text(form, 'text');
  if (!ID.test(itemId) || !action.success || (action.data === 'answer' && answer === '')) {
    return { ok: false, summary: [RESOLVE_FAILURE_TEXT.invalid] };
  }
  const res = await resolveNeedsYou(
    await deps(),
    itemId,
    action.data === 'answer'
      ? answerFromForm(answer, text(form, 'save'), text(form, 'everywhere'))
      : action.data === 'confirm_mapping'
        ? mappingFromForm(text(form, 'intentKey'))
        : { action: action.data },
  );
  if (!res.ok) return { ok: false, summary: [RESOLVE_FAILURE_TEXT[res.reason]] };
  revalidatePath(PAGE);
  return { ok: true, message: OUTCOME_TEXT[res.value] };
}
