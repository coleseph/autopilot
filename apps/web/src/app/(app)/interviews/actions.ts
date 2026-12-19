'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { dismissInterview, scheduleInterview, thankYouSent } from '../../../lib/interviews-api.js';
import { toIso } from '../../../lib/interviews-view.js';
import { requireSession } from '../../../lib/session.js';
import type { SupportApiDeps } from '../../../lib/support-api.js';

const PAGE = '/interviews';
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function deps(): Promise<SupportApiDeps> {
  const jar = await cookies();
  return {
    apiOrigin: process.env.API_INTERNAL_ORIGIN,
    cookieHeader: jar
      .getAll()
      .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
      .join('; '),
  };
}

const text = (form: FormData, key: string): string => {
  const v = form.get(key);
  return typeof v === 'string' ? v.trim() : '';
};

export async function interviewAction(form: FormData): Promise<void> {
  await requireSession();
  const itemId = text(form, 'itemId');
  const action = text(form, 'action');
  if (!ID.test(itemId)) redirect(`${PAGE}?error=invalid`);
  const d = await deps();
  let res;
  if (action === 'schedule') {
    const at = toIso(text(form, 'when'), text(form, 'offset'));
    if (at === null) redirect(`${PAGE}?error=invalid`);
    res = await scheduleInterview(d, itemId, at);
  } else if (action === 'thank_you') res = await thankYouSent(d, itemId);
  else if (action === 'dismiss') res = await dismissInterview(d, itemId);
  else redirect(`${PAGE}?error=invalid`);
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  redirect(`${PAGE}?notice=${action}`);
}
