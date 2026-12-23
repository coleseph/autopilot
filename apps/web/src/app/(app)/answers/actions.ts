'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import {
  deleteSamples,
  loadSelfId,
  revealSelfId,
  saveAnswer,
  saveBannedPhrases,
  saveSamples,
  saveSelfId,
  type ApiDeps,
} from '../../../lib/answers-api.js';
import {
  OPTIONS_CHANGED,
  chosenLabels,
  parsePhrases,
  parseSamples,
  validChoices,
} from '../../../lib/answers-view.js';
import { parseSetCookie } from '../../../lib/set-cookie.js';
import { requireSession } from '../../../lib/session.js';
import { serverDeps } from '../../../lib/server-api.js';
import { startStepUp, verifyStepUp, type FailureReason } from '../../../lib/support-api.js';

const KEY = /^[a-z0-9_]{1,80}$/;

async function deps(): Promise<ApiDeps> {
  return await serverDeps();
}

const text = (form: FormData, key: string): string => {
  const v = form.get(key);
  return typeof v === 'string' ? v.trim() : '';
};

/** Saves the user's own wording for one standard answer. */
export async function saveAnswerAction(form: FormData): Promise<void> {
  await requireSession();
  const key = text(form, 'intentKey');
  const value = text(form, 'value');
  if (!KEY.test(key) || value === '' || value.length > 2000) redirect('/answers?error=invalid');
  const res = await saveAnswer(await deps(), key, value);
  if (!res.ok) redirect(`/answers?error=${res.reason}`);
  redirect('/answers?notice=answer_saved');
}

/**
 * Saves one explicit self-ID choice. The choice ids come from the form, are checked against the
 * options the API offers for that question, and are sent to the API; they are never put in a URL
 * or kept anywhere else.
 */
export async function saveSelfIdAction(form: FormData): Promise<void> {
  await requireSession();
  const key = text(form, 'intentKey');
  if (!KEY.test(key)) redirect('/answers/self-id?error=invalid');
  const d = await deps();
  const status = await loadSelfId(d);
  if (!status.ok) redirect(`/answers/self-id?error=${status.reason}`);
  const q = status.value.questions.find((x) => x.intentKey === key);
  if (q === undefined) redirect('/answers/self-id?error=not_found');
  const ids = form.getAll('choice').filter((v): v is string => typeof v === 'string');
  const choices = validChoices(q, ids);
  if (choices.length === 0) redirect('/answers/self-id?error=invalid');
  const res = await saveSelfId(d, key, choices);
  if (!res.ok) redirect(`/answers/self-id?error=${res.reason}`);
  redirect('/answers/self-id?notice=self_id_saved');
}

/** Sends a code to the user's authenticator, then shows the code box on the reveal page. */
export async function requestRevealCodeAction(form: FormData): Promise<void> {
  await requireSession();
  const key = text(form, 'intentKey');
  if (!KEY.test(key)) redirect('/answers/self-id?error=invalid');
  const page = `/answers/self-id/${key}`;
  const res = await startStepUp(await deps());
  if (!res.ok) redirect(`${page}?error=${res.reason}`);
  redirect(`${page}?challenge=${encodeURIComponent(res.value.challengeId)}`);
}

/** Checks the code and sets the step-up cookie, then returns to the reveal page. Nothing is read here. */
export async function verifyRevealCodeAction(form: FormData): Promise<void> {
  await requireSession();
  const key = text(form, 'intentKey');
  if (!KEY.test(key)) redirect('/answers/self-id?error=invalid');
  const page = `/answers/self-id/${key}`;
  const challenge = text(form, 'challenge');
  const code = text(form, 'code');
  if (challenge === '' || !/^\d{6}$/.test(code)) redirect(`${page}?error=invalid`);
  const verified = await verifyStepUp(await deps(), challenge, code);
  if (!verified.ok) redirect(`${page}?error=${verified.reason}`);
  const jar = await cookies();
  for (const raw of verified.value.setCookies) {
    const c = parseSetCookie(raw);
    if (c === null) continue;
    jar.set(c.name, c.value, {
      path: c.path,
      httpOnly: c.httpOnly,
      secure: c.secure,
      ...(c.sameSite ? { sameSite: c.sameSite } : {}),
      ...(c.maxAge === undefined ? {} : { maxAge: c.maxAge }),
    });
  }
  redirect(page);
}

export async function saveBannedAction(form: FormData): Promise<void> {
  await requireSession();
  const phrases = parsePhrases(text(form, 'phrases'));
  const res = await saveBannedPhrases(await deps(), phrases);
  if (!res.ok) redirect(`/answers/voice?error=${res.reason}`);
  redirect('/answers/voice?notice=banned_saved');
}

export async function saveSamplesAction(form: FormData): Promise<void> {
  await requireSession();
  const parsed = parseSamples(text(form, 'samples'));
  if (!parsed.ok) redirect('/answers/voice?error=invalid');
  const res = await saveSamples(await deps(), parsed.samples);
  if (!res.ok) redirect(`/answers/voice?error=${res.reason}`);
  redirect('/answers/voice?notice=samples_saved');
}

export async function deleteSamplesAction(): Promise<void> {
  await requireSession();
  const res = await deleteSamples(await deps());
  if (!res.ok) redirect(`/answers/voice?error=${res.reason}`);
  redirect('/answers/voice?notice=samples_deleted');
}

export type SelfIdRevealResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly reason: FailureReason | typeof OPTIONS_CHANGED };

/**
 * Reads one saved self-ID choice when the person taps "Show" (T-732 follow-up, watchdog review of
 * #346). A POST, never part of a page render: the labels travel only in this action's response
 * into component state, so they are not in the document, a reload or prefetch does not spend the
 * shared reveal budget, and each audited read is a deliberate tap. Only option labels come back,
 * never the stored ids.
 */
export async function revealSelfIdAction(intentKey: string): Promise<SelfIdRevealResult> {
  await requireSession();
  if (!KEY.test(intentKey)) return { ok: false, reason: 'invalid' };
  const d = await deps();
  const status = await loadSelfId(d);
  if (!status.ok) return status;
  const question = status.value.questions.find((x) => x.intentKey === intentKey);
  if (question === undefined) return { ok: false, reason: 'not_found' };
  const res = await revealSelfId(d, intentKey);
  if (!res.ok) return res;
  const labels = chosenLabels(question, res.value);
  if (labels.length === 0) return { ok: false, reason: OPTIONS_CHANGED };
  return { ok: true, value: labels.join(', ') };
}
