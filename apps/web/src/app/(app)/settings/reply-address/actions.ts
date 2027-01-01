'use server';

import { redirect } from 'next/navigation';
import { chooseReplyAddress } from '../../../../lib/job-mail-api.js';
import { serverDeps } from '../../../../lib/server-api.js';
import { requireSession } from '../../../../lib/session.js';

const PAGE = '/settings/reply-address';
const CHOICES = { application: 'application', forwarding: 'forwarding', plain: null } as const;

/** Saves where employers' replies go. It changes new applications only. */
export async function chooseAction(form: FormData): Promise<void> {
  await requireSession();
  const v = form.get('choice');
  if (typeof v !== 'string' || !Object.hasOwn(CHOICES, v)) redirect(`${PAGE}?error=invalid`);
  const res = await chooseReplyAddress(await serverDeps(), CHOICES[v as keyof typeof CHOICES]);
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  redirect(`${PAGE}?notice=${res.value.waitUntil === null ? 'saved' : 'wait'}`);
}
