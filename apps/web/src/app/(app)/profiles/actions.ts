'use server';

import { redirect } from 'next/navigation';
import {
  createProfile,
  loadProfile,
  saveTitles,
  updateProfile,
  runProfileAction,
  type ApiDeps,
  type ProfileAction,
} from '../../../lib/profiles-api.js';
import {
  addTitle,
  encodeIssues,
  isId,
  optionalNumber,
  removeTitle,
  titleIds,
} from '../../../lib/profiles-view.js';
import { requireSession } from '../../../lib/session.js';
import { serverDeps } from '../../../lib/server-api.js';

const PAGE = '/profiles';
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const deps = (): Promise<ApiDeps> => serverDeps();

const text = (form: FormData, key: string): string => {
  const v = form.get(key);
  return typeof v === 'string' ? v.trim() : '';
};

/** A whole number from the form, or undefined when blank. Text that is not a number is dropped (the API default applies). */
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
  redirect(`${PAGE}/${res.value.id}?notice=created`);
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

function bad(id: string, field: string): never {
  redirect(`${PAGE}/${id}?error=invalid&fe=${field}.invalid_type`);
}

/** Saves the settings form. A blank optional field clears that setting. */
export async function updateProfileAction(form: FormData): Promise<void> {
  await requireSession();
  const id = text(form, 'profileId');
  if (!isId(id)) redirect(`${PAGE}?error=invalid`);
  const autonomy = text(form, 'autonomy');
  const dailyCap = optionalNumber(text(form, 'dailyCap'));
  const weeklyCap = optionalNumber(text(form, 'weeklyCap'));
  const fit = optionalNumber(text(form, 'fitThreshold'));
  if (dailyCap === 'invalid') bad(id, 'dailyCap');
  if (weeklyCap === 'invalid') bad(id, 'weeklyCap');
  if (fit === 'invalid') bad(id, 'fitThreshold');
  const email = text(form, 'contactEmailOverride');
  const res = await updateProfile(await deps(), id, {
    name: text(form, 'name').slice(0, 80),
    autonomy: autonomy === 'manual' || autonomy === 'one_tap' ? autonomy : null,
    dailyCap,
    weeklyCap,
    fitThreshold: fit,
    contactEmailOverride: email === '' ? null : email,
  });
  if (!res.ok) {
    const fe = encodeIssues(res.issues);
    redirect(
      `${PAGE}/${id}?error=${res.reason}${fe === '' ? '' : `&fe=${encodeURIComponent(fe)}`}`,
    );
  }
  redirect(`${PAGE}/${id}?notice=saved`);
}

async function changeTitles(
  form: FormData,
  change: (ids: string[], titleId: string) => string[],
  notice: string,
): Promise<void> {
  await requireSession();
  const id = text(form, 'profileId');
  const titleId = text(form, 'titleId');
  if (!isId(id) || !isId(titleId)) redirect(`${PAGE}?error=invalid`);
  const d = await deps();
  const current = await loadProfile(d, id);
  if (!current.ok) redirect(`${PAGE}/${id}?error=${current.reason}`);
  const res = await saveTitles(d, id, change(titleIds(current.value), titleId));
  if (!res.ok) {
    const fe = encodeIssues(res.issues);
    redirect(
      `${PAGE}/${id}?error=${res.reason}${fe === '' ? '' : `&fe=${encodeURIComponent(fe)}`}`,
    );
  }
  redirect(`${PAGE}/${id}?notice=${notice}`);
}

export async function addTitleAction(form: FormData): Promise<void> {
  await changeTitles(form, addTitle, 'title_added');
}
export async function removeTitleAction(form: FormData): Promise<void> {
  await changeTitles(form, removeTitle, 'title_removed');
}
