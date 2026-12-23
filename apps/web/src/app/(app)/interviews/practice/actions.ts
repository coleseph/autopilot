'use server';

import type { ActionResult } from '@autopilot/ui';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { PRACTICE_TEXT_MAX } from '@autopilot/contracts';
import {
  ERROR,
  NOTICE,
  PRACTICE_TEXT_MIN_WORDS,
  wordCount,
} from '../../../../lib/practice-view.js';
import { requireSession } from '../../../../lib/session.js';
import { getPracticeSource } from '../../../../practice/source.js';

const PAGE = '/interviews/practice';
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY = /^(pack|req|common):[A-Za-z0-9_-]{1,64}$/;

const field = (form: FormData, name: string): string => {
  const v = form.get(name);
  return typeof v === 'string' ? v : '';
};

export async function startPractice(form: FormData): Promise<void> {
  await requireSession();
  const key = field(form, 'questionKey');
  if (!KEY.test(key)) redirect(`${PAGE}?error=invalid`);
  const mode = field(form, 'mode') === 'voice' ? 'voice' : 'text';
  const res = await getPracticeSource().create(key, mode);
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  redirect(`${PAGE}/${res.value.id}`);
}

/** "Type instead": a typed session for the same question, then the unused voice session goes. */
export async function typeInstead(form: FormData): Promise<void> {
  await requireSession();
  const id = field(form, 'sessionId');
  if (!ID.test(id)) redirect(`${PAGE}?error=not_found`);
  const source = getPracticeSource();
  const old = await source.get(id);
  if (!old.ok) redirect(`${PAGE}?error=${old.reason}`);
  const res = await source.create(old.value.questionKey, 'text');
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  if (old.value.status === 'awaiting_answer') await source.remove(id);
  redirect(`${PAGE}/${res.value.id}`);
}

/** Voice consent is its own explicit step; withdrawing it is one press (AC 4). */
export async function setVoiceConsent(
  _previous: ActionResult,
  form: FormData,
): Promise<ActionResult> {
  await requireSession();
  const granted = field(form, 'granted') === 'yes';
  const res = await getPracticeSource().setConsent(granted);
  if (!res.ok) return { ok: false, summary: [ERROR[res.reason]] };
  revalidatePath(PAGE);
  return { ok: true, message: NOTICE[granted ? 'voice_on' : 'voice_off'] ?? 'Saved.' };
}

export async function answerPractice(form: FormData): Promise<void> {
  await requireSession();
  const id = field(form, 'sessionId');
  if (!ID.test(id)) redirect(`${PAGE}?error=not_found`);
  const text = field(form, 'text').trim();
  if (text.length > PRACTICE_TEXT_MAX || wordCount(text) < PRACTICE_TEXT_MIN_WORDS)
    redirect(`${PAGE}/${id}?error=short`);
  const res = await getPracticeSource().answer(id, text);
  if (!res.ok) redirect(`${PAGE}/${id}?error=${res.reason}`);
  redirect(`${PAGE}/${id}`);
}

export async function deletePractice(form: FormData): Promise<void> {
  await requireSession();
  const id = field(form, 'sessionId');
  if (!ID.test(id)) redirect(`${PAGE}?error=not_found`);
  const res = await getPracticeSource().remove(id);
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  redirect(`${PAGE}?notice=deleted`);
}
