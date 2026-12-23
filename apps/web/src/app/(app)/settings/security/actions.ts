'use server';

import { redirect } from 'next/navigation';
import { requireSession } from '../../../../lib/session.js';
import { serverDeps } from '../../../../lib/server-api.js';
import { redeemStepUp } from '../../../../lib/step-up.js';
import { revokeDevice, revokeOtherSessions, revokeSession } from '../../../../lib/security-api.js';
import { startStepUp } from '../../../../lib/support-api.js';

const PAGE = '/settings/security';
const UUID = /^[0-9a-f-]{36}$/i;
const SESSION_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

const text = (form: FormData, key: string): string => {
  const v = form.get(key);
  return typeof v === 'string' ? v.trim() : '';
};

/** Sends a code to the visitor's authenticator, then shows the code box for the action. */
export async function requestCodeAction(form: FormData): Promise<void> {
  await requireSession();
  const action = text(form, 'action') === 'revoke_others' ? 'revoke_others' : null;
  if (action === null) redirect(`${PAGE}?error=invalid`);
  const res = await startStepUp(await serverDeps());
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  redirect(`${PAGE}?stepup=${action}&challenge=${encodeURIComponent(res.value.challengeId)}`);
}

export async function revokeSessionAction(form: FormData): Promise<void> {
  await requireSession();
  const id = text(form, 'sessionId');
  if (!SESSION_ID.test(id)) redirect(`${PAGE}?error=invalid`);
  const res = await revokeSession(await serverDeps(), id);
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  redirect(`${PAGE}?notice=session_revoked`);
}

/** Signs out every other session. Needs a fresh step-up: without one the page asks for it and the same form resumes it. */
export async function revokeOthersAction(form: FormData): Promise<void> {
  await requireSession();
  const deps = await serverDeps();
  const stepUpCookies = await redeemStepUp(form, deps, PAGE);
  const res = await revokeOtherSessions(deps, stepUpCookies);
  if (!res.ok) {
    if (res.reason === 'step_up_required') redirect(`${PAGE}?stepup=revoke_others`);
    redirect(`${PAGE}?error=${res.reason}`);
  }
  redirect(`${PAGE}?notice=others_revoked`);
}

export async function revokeDeviceAction(form: FormData): Promise<void> {
  await requireSession();
  const id = text(form, 'pairingId');
  if (!UUID.test(id)) redirect(`${PAGE}?error=invalid`);
  const res = await revokeDevice(await serverDeps(), id);
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  redirect(`${PAGE}?notice=device_revoked`);
}
