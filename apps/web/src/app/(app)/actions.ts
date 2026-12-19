'use server';

import { NeedsYouAction } from '@autopilot/contracts';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { resolveNeedsYou, type ApiDeps } from '../../lib/needs-you-api.js';
import { requireSession } from '../../lib/session.js';

const PAGE = '/';
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function deps(): Promise<ApiDeps> {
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

/** Resolves one needs-you item (T-410): answer it (save or use once), mark it done, or withdraw. */
export async function resolveNeedsYouAction(form: FormData): Promise<void> {
  await requireSession();
  const itemId = text(form, 'itemId');
  const action = NeedsYouAction.safeParse(text(form, 'action'));
  const answer = text(form, 'text');
  if (!ID.test(itemId) || !action.success || (action.data === 'answer' && answer === '')) {
    redirect(`${PAGE}?error=invalid`);
  }
  const res = await resolveNeedsYou(
    await deps(),
    itemId,
    action.data === 'answer'
      ? { action: 'answer', text: answer.slice(0, 4000), save: text(form, 'save') === 'save' }
      : { action: action.data },
  );
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  redirect(`${PAGE}?notice=${res.value}`);
}
