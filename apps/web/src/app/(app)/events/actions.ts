'use server';

import {
  EVENT_REGISTER_TEXT,
  SLOT_RESULT_TEXT,
  type SlotIntent,
} from '@autopilot/app-client/events';
import type { ActionResult } from '@autopilot/ui';
import { revalidatePath } from 'next/cache';
import { getEventsSource } from '../../../events/source.js';
import { requireSession } from '../../../lib/session.js';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const idOf = (form: FormData): string | null => {
  const v = form.get('eventId');
  return typeof v === 'string' && ID.test(v) ? v : null;
};

const SAME = 'Something went wrong. Nothing was changed. Try again.';

/** Registering takes an account and nothing else; it shares nothing with the host. */
export async function registerAction(
  _previous: ActionResult,
  form: FormData,
): Promise<ActionResult> {
  await requireSession();
  const id = idOf(form);
  if (id === null) return { ok: false, message: SAME };
  const res = await getEventsSource().register(id);
  if (!res.ok) return { ok: false, message: EVENT_REGISTER_TEXT[res.reason] ?? SAME };
  revalidatePath(`/events/${id}`);
  revalidatePath('/events');
  return { ok: true, message: 'You are registered.' };
}

/** One press ends the registration and every booking, and frees the places at once. */
export async function cancelAction(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  await requireSession();
  const id = idOf(form);
  if (id === null) return { ok: false, message: SAME };
  const res = await getEventsSource().cancel(id);
  if (!res.ok) return { ok: false, message: EVENT_REGISTER_TEXT[res.reason] ?? SAME };
  revalidatePath(`/events/${id}`);
  revalidatePath('/events');
  return { ok: true, message: 'Your registration is cancelled.' };
}

const INTENTS: readonly SlotIntent[] = ['book', 'unbook', 'join', 'leave', 'take'];

/** Book, cancel, join or leave the waitlist, or take an offered place: one press, one fixed sentence. */
export async function slotAction(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  await requireSession();
  const id = idOf(form);
  const ref = form.get('ref');
  const intent = INTENTS.find((i) => i === form.get('intent'));
  if (id === null || intent === undefined || typeof ref !== 'string' || !ID.test(ref))
    return { ok: false, message: SAME };
  const res = await getEventsSource().change(id, intent, ref);
  if (!res.ok)
    return {
      ok: false,
      message:
        res.reason === 'signed_out'
          ? (EVENT_REGISTER_TEXT.signed_out ?? SAME)
          : SLOT_RESULT_TEXT.refused,
    };
  revalidatePath(`/events/${id}`);
  return res.value
    ? { ok: true, message: SLOT_RESULT_TEXT[intent] }
    : { ok: false, message: SLOT_RESULT_TEXT.expired };
}
