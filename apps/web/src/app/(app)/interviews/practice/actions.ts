'use server';

import { redirect } from 'next/navigation';
import { PRACTICE_TEXT_MAX } from '@autopilot/contracts';
import { PRACTICE_TEXT_MIN_WORDS, wordCount } from '../../../../lib/practice-view.js';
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
  const res = await getPracticeSource().create(key);
  if (!res.ok) redirect(`${PAGE}?error=${res.reason}`);
  redirect(`${PAGE}/${res.value.id}`);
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
