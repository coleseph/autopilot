'use server';

import { redirect } from 'next/navigation';
import { disconnectGmail, setMode, startConnect, undoActivity } from '../../../lib/inbox-api.js';
import { asMode, isGoogleConsentUrl } from '../../../lib/inbox-view.js';
import { requireSession } from '../../../lib/session.js';
import { serverDeps } from '../../../lib/server-api.js';

const PAGE = '/inbox';
const UUID = /^[0-9a-f-]{36}$/i;

const text = (form: FormData, key: string): string => {
  const v = form.get(key);
  return typeof v === 'string' ? v.trim() : '';
};

/** Sends the visitor to Google's consent screen. The disclosure sits right above the button that posts here. */
export async function connectAction(): Promise<void> {
  await requireSession();
  const res = await startConnect(await serverDeps());
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  if (!isGoogleConsentUrl(res.value)) redirect(`${PAGE}?error=unavailable`);
  redirect(res.value);
}

export async function modeAction(form: FormData): Promise<void> {
  await requireSession();
  const mode = asMode(text(form, 'mode'));
  if (mode === undefined) redirect(`${PAGE}?error=invalid`);
  const res = await setMode(await serverDeps(), mode);
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  redirect(`${PAGE}?notice=mode_saved`);
}

export async function undoAction(form: FormData): Promise<void> {
  await requireSession();
  const id = text(form, 'eventId');
  if (!UUID.test(id)) redirect(`${PAGE}?error=invalid`);
  const res = await undoActivity(await serverDeps(), id);
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  redirect(`${PAGE}?notice=undone`);
}

export async function disconnectAction(): Promise<void> {
  await requireSession();
  const res = await disconnectGmail(await serverDeps());
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  redirect(`${PAGE}?notice=disconnecting`);
}
