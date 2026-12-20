'use server';

import { redirect } from 'next/navigation';
import {
  createProfile,
  runProfileAction,
  type ApiDeps,
  type ProfileAction,
} from '../../../lib/profiles-api.js';
import { encodeIssues } from '../../../lib/profiles-view.js';
import { requireSession } from '../../../lib/session.js';
import { serverDeps } from '../../../lib/server-api.js';

const PAGE = '/profiles';
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const deps = (): Promise<ApiDeps> => serverDeps();

const text = (form: FormData, key: string): string => {
  const v = form.get(key);
  return typeof v === 'string' ? v.trim() : '';
};

/** A whole number from the form, or undefined when blank. NaN is passed on so the API says why. */
function whole(form: FormData, key: string): number | undefined {
  const v = text(form, key);
  return v === '' ? undefined : Number(v);
}

/** Creates a profile. The API checks every field; its issues come back beside the fields. */
export async function createProfileAction(form: FormData): Promise<void> {
  await requireSession();
  const name = text(form, 'name').slice(0, 80);
  const autonomy = text(form, 'autonomy');
  const dailyCap = whole(form, 'dailyCap');
  const weeklyCap = whole(form, 'weeklyCap');
  const res = await createProfile(await deps(), {
    name,
    ...(autonomy === 'manual' || autonomy === 'one_tap' ? { autonomy } : {}),
    ...(dailyCap === undefined || !Number.isFinite(dailyCap) ? {} : { dailyCap }),
    ...(weeklyCap === undefined || !Number.isFinite(weeklyCap) ? {} : { weeklyCap }),
  });
  if (!res.ok) {
    const fe = encodeIssues(res.issues);
    redirect(
      `${PAGE}?error=${res.reason}${fe === '' ? '' : `&fe=${encodeURIComponent(fe)}`}&name=${encodeURIComponent(name)}`,
    );
  }
  redirect(`${PAGE}?notice=created`);
}

async function act(form: FormData, action: ProfileAction, notice: string): Promise<void> {
  await requireSession();
  const id = text(form, 'profileId');
  if (!ID.test(id)) redirect(`${PAGE}?error=invalid`);
  const res = await runProfileAction(await deps(), action, id);
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  redirect(`${PAGE}?notice=${notice}`);
}

export async function duplicateProfileAction(form: FormData): Promise<void> {
  await act(form, 'duplicate', 'duplicated');
}
export async function archiveProfileAction(form: FormData): Promise<void> {
  await act(form, 'archive', 'archived');
}
export async function makeDefaultAction(form: FormData): Promise<void> {
  await act(form, 'make_default', 'made_default');
}
