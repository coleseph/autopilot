'use server';

import {
  INTRO_ANSWER_KINDS,
  INTRO_PROFILE_MAX,
  INTRO_WORDS_BOXES,
  INTRO_WORDS_MAX,
  type IntroAnswerKind,
} from '@autopilot/contracts';
import type { ActionResult } from '@autopilot/ui';
import { revalidatePath } from 'next/cache';
import { getIntroduceSource } from '../../../../introduce/source.js';
import { requireSession } from '../../../../lib/session.js';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE = '/interviews/introduce';

const text = (form: FormData, key: string): string => {
  const v = form.get(key);
  return typeof v === 'string' ? v.trim() : '';
};

/** One fixed sentence per closed reason. None of them says what was typed or why it was refused. */
const FAILED: Readonly<Record<string, string>> = {
  invalid: 'Please say that another way and try again.',
  limit_reached: 'Wait for your other drafts to finish first.',
  not_found: 'That answer is gone. Reload the page.',
  signed_out: 'Please sign in again.',
};
const failed = (reason: string): ActionResult => ({
  ok: false,
  message: FAILED[reason] ?? 'Something went wrong. Nothing was changed. Try again.',
});

/** Asks for a draft. The words the person typed go to the API and nowhere else. */
export async function requestIntro(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  await requireSession();
  const kind = INTRO_ANSWER_KINDS.find((k): k is IntroAnswerKind => k === text(form, 'kind'));
  const profileKey = text(form, 'profileKey');
  if (kind === undefined || profileKey === '' || profileKey.length > INTRO_PROFILE_MAX)
    return failed('invalid');
  const ownWords = [...Array(INTRO_WORDS_BOXES).keys()]
    .map((i) => text(form, `words${String(i)}`))
    .filter((w) => w !== '');
  if (ownWords.some((w) => w.length > INTRO_WORDS_MAX)) return failed('invalid');
  const res = await getIntroduceSource().request({ kind, profileKey, ownWords });
  if (!res.ok) return failed(res.reason);
  revalidatePath(PAGE);
  return { ok: true, message: 'Asked. Your answer will show up below.' };
}

export async function editIntro(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  await requireSession();
  const id = text(form, 'versionId');
  const body = text(form, 'text');
  if (!ID.test(id) || body === '') return failed('invalid');
  const res = await getIntroduceSource().edit(id, body);
  if (!res.ok) return failed(res.reason);
  revalidatePath(PAGE);
  return { ok: true, message: 'Saved as a new version. The old one is kept.' };
}

export async function deleteIntro(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  await requireSession();
  const id = text(form, 'versionId');
  if (!ID.test(id)) return failed('invalid');
  const res = await getIntroduceSource().remove(id);
  if (!res.ok) return failed(res.reason);
  revalidatePath(PAGE);
  return { ok: true, message: 'Deleted.' };
}

/** Takes an answer that did not come out off the list. */
export async function dismissIntro(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  await requireSession();
  const id = text(form, 'requestId');
  if (!ID.test(id)) return failed('invalid');
  const res = await getIntroduceSource().dismiss(id);
  if (!res.ok) return failed(res.reason);
  revalidatePath(PAGE);
  return { ok: true, message: 'Removed.' };
}
