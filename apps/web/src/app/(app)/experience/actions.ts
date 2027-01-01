'use server';

import { ABOUT_WORK_QUESTION } from '@autopilot/core';
import { redirect } from 'next/navigation';
import {
  createFact,
  createItem,
  deleteFact,
  deleteItem,
  patchFact,
  patchItem,
  screenText,
  startImport,
  type ApiDeps,
  type ItemBody,
} from '../../../lib/experience-api.js';
import {
  NOTE_IDLE,
  SCREEN_CUT_TEXT,
  type NoteFormState,
} from '../../../lib/experience-notes-view.js';
import { dateFromInput, encodeIssues } from '../../../lib/experience-view.js';
import { RESUME_MAX_BYTES, resumeType } from '../../../lib/resume-import-view.js';
import { isId } from '../../../lib/profiles-view.js';
import { requireSession } from '../../../lib/session.js';
import { serverDeps } from '../../../lib/server-api.js';

const PAGE = '/experience';
const deps = (): Promise<ApiDeps> => serverDeps();
const text = (form: FormData, key: string): string => {
  const v = form.get(key);
  return typeof v === 'string' ? v.trim() : '';
};

function go(query: string): never {
  redirect(`${PAGE}?${query}`);
}

/**
 * The four screened saves take `(previous state, form)` so `useActionState` can post them as a
 * real form: the page works before hydration and without JavaScript, and the words never go into
 * an address (T-741 D3).
 *
 * T-741 D11: the screen's two answers on a by-hand save. `unsure` asks the one fixed question
 * (a yes goes back with `aboutWork`); `cut` hands back the same fields without the part the
 * screen would cut. The words stay in the response only. Nothing is logged, counted or stored.
 */
async function screenState(
  res: Failed,
  form: FormData,
  fields: readonly string[],
): Promise<NoteFormState | undefined> {
  const codes = res.issues.map((i) => i.code);
  // Everything the form sent goes back, as typed, in the response only: a form reset never loses a
  // choice (kind, dates, the current-job box), and "Yes" sends exactly what the person wrote.
  const sent = echoed(form);
  if (codes.includes('screen_unsure'))
    return { ...NOTE_IDLE, error: ABOUT_WORK_QUESTION, askAboutWork: true, values: sent };
  if (!codes.includes('screen_cut')) return undefined;
  const values: Record<string, string> = { ...sent };
  for (const f of fields) {
    const v = text(form, f);
    const out = v === '' ? null : await screenText(await deps(), v);
    values[f] = out?.ok === true ? out.value.text : v;
  }
  return { ...NOTE_IDLE, error: SCREEN_CUT_TEXT, values };
}

/** Every string the form sent except its hidden ids and React's own fields; a checkbox is `on`. */
function echoed(form: FormData): Record<string, string> {
  const skip = new Set(['itemId', 'factId', 'aboutWork']);
  const out: Record<string, string> = {};
  for (const [name, value] of form.entries())
    if (typeof value === 'string' && !skip.has(name) && !name.startsWith('$')) out[name] = value;
  return out;
}

const aboutWork = (form: FormData): { aboutWork: true } | Record<string, never> =>
  form.get('aboutWork') === '1' ? { aboutWork: true } : {};

type Failed = { ok: false; reason: string; issues: Parameters<typeof encodeIssues>[0] };
function fail(res: Failed, where: string): never {
  const fe = encodeIssues(res.issues);
  go(`error=${res.reason}${fe === '' ? '' : `&fe=${encodeURIComponent(fe)}`}&at=${where}`);
}

/** The item fields of a form; blank optional fields clear the value. */
function itemBody(form: FormData, where: string): ItemBody & { title: string } {
  const start = dateFromInput(text(form, 'start'));
  const end = dateFromInput(text(form, 'end'));
  if (start === 'invalid') go(`error=invalid&fe=start.invalid_format&at=${where}`);
  if (end === 'invalid') go(`error=invalid&fe=end.invalid_format&at=${where}`);
  const kind = text(form, 'kind');
  const current = form.get('isCurrent') === 'on';
  return {
    ...aboutWork(form),
    title: text(form, 'title'),
    kind: kind === 'education' || kind === 'volunteer' || kind === 'project' ? kind : 'role',
    employer: text(form, 'employer') === '' ? null : text(form, 'employer'),
    location: text(form, 'location') === '' ? null : text(form, 'location'),
    start,
    end: current ? null : end,
    isCurrent: current,
  };
}

export async function addItemAction(_prev: NoteFormState, form: FormData): Promise<NoteFormState> {
  await requireSession();
  const res = await createItem(await deps(), itemBody(form, 'new-item'));
  if (!res.ok)
    return (await screenState(res, form, ['title', 'employer'])) ?? fail(res, 'new-item');
  go('notice=item_added');
}

export async function saveItemAction(_prev: NoteFormState, form: FormData): Promise<NoteFormState> {
  await requireSession();
  const id = text(form, 'itemId');
  if (!isId(id)) go('error=invalid');
  const res = await patchItem(await deps(), id, itemBody(form, id));
  if (!res.ok) return (await screenState(res, form, ['title', 'employer'])) ?? fail(res, id);
  go('notice=item_saved');
}

export async function deleteItemAction(form: FormData): Promise<void> {
  await requireSession();
  const id = text(form, 'itemId');
  if (!isId(id)) go('error=invalid');
  const res = await deleteItem(await deps(), id);
  if (!res.ok) fail(res, id);
  go('notice=item_deleted');
}

export async function addFactAction(_prev: NoteFormState, form: FormData): Promise<NoteFormState> {
  await requireSession();
  const raw = text(form, 'itemId');
  const itemId = raw === '' ? null : raw;
  if (itemId !== null && !isId(itemId)) go('error=invalid');
  const res = await createFact(
    await deps(),
    itemId,
    text(form, 'text'),
    form.get('aboutWork') === '1' ? true : undefined,
  );
  if (!res.ok)
    return (await screenState(res, form, ['text'])) ?? fail(res, `new-fact-${itemId ?? 'other'}`);
  go('notice=fact_added');
}

export async function saveFactAction(_prev: NoteFormState, form: FormData): Promise<NoteFormState> {
  await requireSession();
  const id = text(form, 'factId');
  if (!isId(id)) go('error=invalid');
  const res = await patchFact(await deps(), id, { text: text(form, 'text'), ...aboutWork(form) });
  if (!res.ok) return (await screenState(res, form, ['text'])) ?? fail(res, id);
  go('notice=fact_saved');
}

/** One switch per button: verified and never-use are explicit, never inferred. */
export async function setFactFlagAction(form: FormData): Promise<void> {
  await requireSession();
  const id = text(form, 'factId');
  const flag = text(form, 'flag');
  const on = text(form, 'on') === '1';
  if (!isId(id) || (flag !== 'verified' && flag !== 'neverUse')) go('error=invalid');
  const res = await patchFact(await deps(), id, { [flag]: on });
  if (!res.ok) fail(res, id);
  go(
    `notice=${flag === 'verified' ? (on ? 'fact_verified' : 'fact_unverified') : on ? 'never_on' : 'never_off'}`,
  );
}

export async function deleteFactAction(form: FormData): Promise<void> {
  await requireSession();
  const id = text(form, 'factId');
  if (!isId(id)) go('error=invalid');
  const res = await deleteFact(await deps(), id);
  if (!res.ok) fail(res, id);
  go('notice=fact_deleted');
}

/** Resume import: the file goes to the API as the user's own upload; the bank fills in the background. */
export async function importResumeAction(form: FormData): Promise<void> {
  await requireSession();
  const file = form.get('resume');
  if (!(file instanceof File) || file.size === 0 || file.size > RESUME_MAX_BYTES)
    go('error=import_type');
  const type = resumeType(file.name);
  if (type === null) go('error=import_type');
  const res = await startImport(await deps(), {
    filename: file.name,
    contentType: type.contentType,
    bytes: new Uint8Array(await file.arrayBuffer()),
  });
  if (!res.ok) go(`error=${res.reason}`);
  if (res.value.status === 'not_clean') go('error=import_not_clean');
  if (res.value.status === 'still_checking') go('error=import_checking');
  go(`import=${res.value.importId}`);
}
