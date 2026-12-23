'use server';

import { PushSubscribeBody } from '@autopilot/contracts';
import type { ActionResult } from '@autopilot/ui';
import { prefsBodyFromForm } from '../../../../lib/notifications-view.js';
import { savePrefs, subscribePush, unsubscribePush } from '../../../../lib/notifications-api.js';
import { requireSession } from '../../../../lib/session.js';
import { serverDeps } from '../../../../lib/server-api.js';

/** Plain-language reasons; an API message or a trace id never reaches the page. */
const SAVE_FAILED: Readonly<Record<string, string>> = {
  invalid: 'Some of these values are not valid. Check them and try again.',
  signed_out: 'You have been signed out. Sign in again to save.',
  limit_reached: 'Too many changes in a short time. Wait a minute and try again.',
};

export async function savePrefsAction(
  _previous: ActionResult,
  form: FormData,
): Promise<ActionResult> {
  await requireSession();
  const parsed = prefsBodyFromForm(form);
  if (!parsed.ok) {
    return { ok: false, message: 'Check the highlighted fields.', fieldErrors: parsed.fieldErrors };
  }
  const res = await savePrefs(await serverDeps(), parsed.body);
  if (!res.ok) {
    return { ok: false, message: SAVE_FAILED[res.reason] ?? 'Could not save. Try again.' };
  }
  return { ok: true, message: 'Saved.' };
}

export type PushActionResult = 'ok' | 'invalid' | 'unavailable' | 'signed_out';

/** The browser's push subscription, from the client button. The endpoint is checked again by the API. */
export async function subscribePushAction(input: unknown): Promise<PushActionResult> {
  await requireSession();
  const parsed = PushSubscribeBody.safeParse(input);
  if (!parsed.success) return 'invalid';
  const res = await subscribePush(await serverDeps(), parsed.data);
  if (res.ok) return 'ok';
  return res.reason === 'signed_out' || res.reason === 'invalid' ? res.reason : 'unavailable';
}

export async function unsubscribePushAction(endpoint: unknown): Promise<PushActionResult> {
  await requireSession();
  if (typeof endpoint !== 'string' || endpoint.length === 0 || endpoint.length > 2048) {
    return 'invalid';
  }
  const res = await unsubscribePush(await serverDeps(), endpoint);
  if (res.ok) return 'ok';
  return res.reason === 'signed_out' ? 'signed_out' : 'unavailable';
}
