'use server';

import type { ActionResult } from '@autopilot/ui';
import { revalidatePath } from 'next/cache';
import { acceptMatch, skipMatch, type ApiDeps } from '../../../lib/jobs-api.js';
import { FAILURE_TEXT, parseSkipReason } from '../../../lib/jobs-view.js';
import { requireSession } from '../../../lib/session.js';
import { serverDeps } from '../../../lib/server-api.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function deps(): Promise<ApiDeps> {
  return await serverDeps();
}

function field(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === 'string' ? v : '';
}

const INVALID: ActionResult = { ok: false, message: FAILURE_TEXT.invalid };

/**
 * Reserves an application for the match; the API enforces every cap and the cooldown. The result
 * shows beside the button and as a toast, and the list is re-read so the card leaves it: no
 * redirect, so the scroll position stays.
 */
export async function acceptAction(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  await requireSession();
  const matchId = field(form, 'matchId');
  if (!UUID.test(matchId)) return INVALID;
  const res = await acceptMatch(await deps(), matchId);
  if (!res.ok) return { ok: false, message: FAILURE_TEXT[res.reason] };
  revalidatePath('/jobs');
  return { ok: true, message: 'Added to your applications.' };
}

/** Skips the match with one reason from a closed list. */
export async function skipAction(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  await requireSession();
  const matchId = field(form, 'matchId');
  const reason = parseSkipReason(field(form, 'reason'));
  if (!UUID.test(matchId) || reason === undefined) return INVALID;
  const res = await skipMatch(await deps(), matchId, reason);
  if (!res.ok) return { ok: false, message: FAILURE_TEXT[res.reason] };
  revalidatePath('/jobs');
  return { ok: true, message: 'Skipped. We use your reason to tune what we show.' };
}
