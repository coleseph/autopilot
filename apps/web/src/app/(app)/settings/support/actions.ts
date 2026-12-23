'use server';

import { SupportDuration, SupportScope } from '@autopilot/contracts';
import type { ActionResult } from '@autopilot/ui';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  createGrant,
  revokeGrant,
  startStepUp,
  type SupportApiDeps,
} from '../../../../lib/support-api.js';
import { redeemStepUp } from '../../../../lib/step-up.js';
import { requireSession } from '../../../../lib/session.js';
import { serverDeps } from '../../../../lib/server-api.js';
import { FAILURE_TEXT } from '../../../../lib/support-view.js';

const PAGE = '/settings/support';

async function deps(): Promise<SupportApiDeps> {
  return await serverDeps();
}

const text = (form: FormData, key: string): string => {
  const v = form.get(key);
  return typeof v === 'string' ? v.trim() : '';
};

/** Sends a code to the user's authenticator, then shows the code box. */
export async function requestCodeAction(): Promise<void> {
  await requireSession();
  const res = await startStepUp(await deps());
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  redirect(`${PAGE}?challenge=${encodeURIComponent(res.value.challengeId)}`);
}

export async function createGrantAction(form: FormData): Promise<void> {
  await requireSession();
  const scopes = SupportScope.array().min(1).safeParse(form.getAll('scopes'));
  const duration = SupportDuration.safeParse(text(form, 'duration'));
  const ticketRef = text(form, 'ticketRef');
  if (
    !scopes.success ||
    !duration.success ||
    (ticketRef !== '' && !/^[A-Za-z0-9-]{1,64}$/.test(ticketRef))
  ) {
    redirect(`${PAGE}?error=invalid`);
  }
  const d = await deps();
  const stepUpCookies = await redeemStepUp(form, d, PAGE);
  const res = await createGrant(
    d,
    { scopes: scopes.data, duration: duration.data, ...(ticketRef ? { ticketRef } : {}) },
    stepUpCookies,
  );
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  redirect(`${PAGE}?notice=created`);
}

/** Ends one grant. Inline, so the list updates in place and the result is announced. */
export async function revokeGrantAction(
  _previous: ActionResult,
  form: FormData,
): Promise<ActionResult> {
  await requireSession();
  const id = text(form, 'grantId');
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { ok: false, summary: [FAILURE_TEXT.invalid] };
  const res = await revokeGrant(await deps(), id);
  if (!res.ok) return { ok: false, summary: [FAILURE_TEXT[res.reason]] };
  revalidatePath(PAGE);
  return { ok: true, message: 'Support access has ended.' };
}
