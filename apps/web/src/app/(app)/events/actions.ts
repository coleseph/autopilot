'use server';

import { EVENT_REGISTER_TEXT } from '@autopilot/app-client/events';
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
