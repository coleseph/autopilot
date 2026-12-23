'use server';

import { redirect } from 'next/navigation';
import {
  deleteOverride,
  putOverride,
  savePreferences,
  type ApiDeps,
} from '../../../lib/profiles-api.js';
import { inputFromForm } from '../../../lib/preferences-view.js';
import { encodeIssues, isId } from '../../../lib/profiles-view.js';
import { requireSession } from '../../../lib/session.js';
import { serverDeps } from '../../../lib/server-api.js';

const deps = (): Promise<ApiDeps> => serverDeps();
const text = (form: FormData, key: string): string => {
  const v = form.get(key);
  return typeof v === 'string' ? v.trim() : '';
};
const KEY = /^[a-z0-9_]{1,80}$/;

function back(to: string, error: string, issues: Parameters<typeof encodeIssues>[0]): never {
  const fe = encodeIssues(issues);
  redirect(`${to}?error=${error}${fe === '' ? '' : `&fe=${encodeURIComponent(fe)}`}`);
}

/** Saves the whole preferences form; the API checks every value. */
export async function savePreferencesAction(form: FormData): Promise<void> {
  await requireSession();
  const id = text(form, 'profileId');
  if (!isId(id)) redirect('/profiles?error=invalid');
  const to = `/profiles/${id}/preferences`;
  const parsed = inputFromForm(form);
  if (!parsed.ok) redirect(`${to}?error=invalid&fe=${parsed.field}.invalid_type`);
  const res = await savePreferences(await deps(), id, parsed.body);
  if (!res.ok) back(to, res.reason, res.issues);
  redirect(`${to}?notice=prefs_saved`);
}

/** Sets this profile's own answer to one question; the value is never shown again. */
export async function saveOverrideAction(form: FormData): Promise<void> {
  await requireSession();
  const id = text(form, 'profileId');
  const key = text(form, 'intentKey');
  if (!isId(id)) redirect('/profiles?error=invalid');
  const to = `/profiles/${id}/answers`;
  if (!KEY.test(key)) redirect(`${to}?error=invalid`);
  const raw = form.get('value');
  const value = typeof raw === 'string' ? raw : '';
  if (value.trim() === '') redirect(`${to}?error=invalid&fe=value.too_small&q=${key}`);
  const res = await putOverride(await deps(), id, key, value);
  if (!res.ok) back(to, res.reason, res.issues);
  redirect(`${to}?notice=answer_saved`);
}

export async function clearOverrideAction(form: FormData): Promise<void> {
  await requireSession();
  const id = text(form, 'profileId');
  const key = text(form, 'intentKey');
  if (!isId(id)) redirect('/profiles?error=invalid');
  const to = `/profiles/${id}/answers`;
  if (!KEY.test(key)) redirect(`${to}?error=invalid`);
  const res = await deleteOverride(await deps(), id, key);
  if (!res.ok) back(to, res.reason, res.issues);
  redirect(`${to}?notice=answer_cleared`);
}
