'use server';

import { createBodyOf } from '@autopilot/app-client/saved-searches';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  createSavedSearch,
  deleteSavedSearch,
  patchSavedSearch,
} from '../../../../lib/saved-searches-api.js';
import { serverDeps } from '../../../../lib/server-api.js';
import { requireSession } from '../../../../lib/session.js';

const PAGE = '/jobs/saved';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const idOf = (form: FormData): string | undefined => {
  const v = form.get('id');
  return typeof v === 'string' && UUID.test(v) ? v : undefined;
};

/** Saves a new search. The name and the words stay in the form post and the API body, never in the address. */
export async function createSavedSearchAction(form: FormData): Promise<void> {
  await requireSession();
  const text = (key: string): string => {
    const v = form.get(key);
    return typeof v === 'string' ? v : '';
  };
  const body = createBodyOf({
    name: text('name'),
    q: text('q'),
    remote: form.getAll('remote').filter((r): r is string => typeof r === 'string'),
    cadence: text('cadence'),
    byEmail: form.get('byEmail') === 'on',
    byPush: form.get('byPush') === 'on',
  });
  if (body === undefined) redirect(`${PAGE}?error=invalid`);
  const res = await createSavedSearch(await serverDeps(), body);
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  revalidatePath(PAGE);
  redirect(`${PAGE}?saved=1`);
}

/** Pauses or resumes a search: no alerts while it is paused. */
export async function pauseSavedSearchAction(form: FormData): Promise<void> {
  await requireSession();
  const id = idOf(form);
  if (id === undefined) redirect(`${PAGE}?error=invalid`);
  const res = await patchSavedSearch(await serverDeps(), id, {
    paused: form.get('paused') === 'true',
  });
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  revalidatePath(PAGE);
  redirect(PAGE);
}

export async function deleteSavedSearchAction(form: FormData): Promise<void> {
  await requireSession();
  const id = idOf(form);
  if (id === undefined) redirect(`${PAGE}?error=invalid`);
  const res = await deleteSavedSearch(await serverDeps(), id);
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  revalidatePath(PAGE);
  redirect(`${PAGE}?deleted=1`);
}
