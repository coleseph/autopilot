'use server';

import type { ActionResult } from '@autopilot/ui';
import { revalidatePath } from 'next/cache';
import {
  SELF_SENT_TEXT,
  WITHDRAW_TEXT,
  WITHDRAWN,
  selfSentRefusalText,
} from '@autopilot/app-client/applications';
import { PipelineUnavailableError, getPipelineSource } from '../../../../pipeline/source.js';
import { requireSession } from '../../../../lib/session.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const fail = (message: string): ActionResult => ({ ok: false, summary: [message] });

function idOf(form: FormData): string | null {
  const v = form.get('applicationId');
  return typeof v === 'string' && UUID.test(v) ? v : null;
}

/** T-1021: "I sent it myself". The API decides; a refusal is worded, never an API message. */
export async function markSentAction(
  _previous: ActionResult,
  form: FormData,
): Promise<ActionResult> {
  return change(form, 'mark');
}

/** T-1021: takes the mark back. */
export async function undoMarkSentAction(
  _previous: ActionResult,
  form: FormData,
): Promise<ActionResult> {
  return change(form, 'undo');
}

async function change(form: FormData, which: 'mark' | 'undo'): Promise<ActionResult> {
  await requireSession();
  const id = idOf(form);
  if (id === null) return fail(SELF_SENT_TEXT.state);
  try {
    const source = getPipelineSource();
    const out = await (which === 'mark' ? source.markSent(id) : source.undoMarkSent(id));
    const refused = selfSentRefusalText(out);
    if (refused !== null) return fail(which === 'undo' ? SELF_SENT_TEXT.undoState : refused);
  } catch (e) {
    if (!(e instanceof PipelineUnavailableError)) throw e;
    return fail(SELF_SENT_TEXT.failed);
  }
  revalidatePath(`/applications/${id}`);
  return { ok: true, message: which === 'mark' ? SELF_SENT_TEXT.marked : SELF_SENT_TEXT.undone };
}

/** Takes back an application sent in the app: the employer's copy closes with it (T-969). */
export async function withdrawAction(
  _previous: ActionResult,
  form: FormData,
): Promise<ActionResult> {
  await requireSession();
  const id = idOf(form);
  if (id === null) return fail(WITHDRAW_TEXT.state);
  const out = await getPipelineSource().withdraw(id);
  if (out === null) return fail(WITHDRAW_TEXT.unavailable);
  if (!out.ok) return fail(WITHDRAW_TEXT.state);
  revalidatePath(`/applications/${id}`);
  return { ok: true, message: WITHDRAWN };
}
