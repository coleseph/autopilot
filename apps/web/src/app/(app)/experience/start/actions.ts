'use server';

import { ABOUT_WORK_QUESTION } from '@autopilot/core';
import { redirect } from 'next/navigation';
import {
  answerNote,
  confirmNote,
  deleteNote,
  screenNoteText,
  startNote,
  type ConfirmBody,
  type NoteOutcome,
} from '../../../../lib/experience-notes-api.js';
import { NOTE_IDLE, type NoteFormState } from '../../../../lib/experience-notes-view.js';
import {
  dateFromInput,
  isKind,
  isNoteLabel,
  noteFailureText,
} from '@autopilot/app-client/experience';
import { isId } from '../../../../lib/profiles-view.js';
import { requireSession } from '../../../../lib/session.js';
import { serverDeps } from '../../../../lib/server-api.js';

const PAGE = '/experience/start';
const text = (form: FormData, key: string): string => {
  const v = form.get(key);
  return typeof v === 'string' ? v.trim() : '';
};
const stop = (error: string, values: Record<string, string> = {}): NoteFormState => ({
  ...NOTE_IDLE,
  error,
  values,
});

function refused(
  out: Extract<NoteOutcome<unknown>, { ok: false }>,
  values: Record<string, string>,
) {
  return stop(noteFailureText(out.code, out.reason), values);
}

/** "Add this": the words are screened and queued in the API; the page then shows the reading. */
export async function startNoteAction(
  _prev: NoteFormState,
  form: FormData,
): Promise<NoteFormState> {
  await requireSession();
  const label = text(form, 'label');
  const words = text(form, 'text');
  const values = { label, text: words };
  if (!isNoteLabel(label) || words === '')
    return stop(noteFailureText('invalid', 'invalid'), values);
  const out = await startNote(await serverDeps(), { label, text: words });
  if (!out.ok) return refused(out, values);
  redirect(PAGE);
}

/** The one question: an answer, or "I'd rather not say". */
export async function answerNoteAction(
  _prev: NoteFormState,
  form: FormData,
): Promise<NoteFormState> {
  await requireSession();
  const id = text(form, 'noteId');
  const words = text(form, 'text');
  const skip = form.get('skip') !== null;
  if (!isId(id) || (!skip && words === ''))
    return stop(noteFailureText('invalid', 'invalid'), { text: words });
  const out = await answerNote(await serverDeps(), id, skip ? { skip: true } : { text: words });
  if (!out.ok) return refused(out, { text: words });
  redirect(PAGE);
}

export async function deleteNoteAction(form: FormData): Promise<void> {
  await requireSession();
  const id = text(form, 'noteId');
  if (isId(id)) await deleteNote(await serverDeps(), id);
  redirect(PAGE);
}

/** Replaces a text with what the screen would keep; the person reads it again before pressing. */
async function offered(words: string): Promise<string> {
  const out = await screenNoteText(await serverDeps(), words);
  return out.ok ? out.value.text : words;
}

type Parsed = { ok: true; id: string; body: ConfirmBody } | { ok: false };

/** The confirm form as the API's body; refuses what the API would refuse, before any call. */
function parseConfirm(form: FormData): Parsed {
  const id = text(form, 'noteId');
  const kind = text(form, 'kind');
  const start = dateFromInput(text(form, 'start'));
  const end = dateFromInput(text(form, 'end'));
  const title = text(form, 'title');
  const facts: ConfirmBody['facts'] = [];
  for (let i = 0; i < 12; i++) {
    const line = text(form, `line-${String(i)}`);
    if (line === '') continue;
    const ref = text(form, `ref-${String(i)}`);
    facts.push(/^[0-7]$/.test(ref) ? { ref: Number(ref), text: line } : { text: line });
  }
  const extra = text(form, 'line-new');
  if (extra !== '') facts.push({ text: extra });
  if (!isId(id) || !isKind(kind) || start === 'invalid' || end === 'invalid') return { ok: false };
  if (title === '' || facts.length === 0) return { ok: false };
  const current = form.get('isCurrent') === 'on';
  const org = text(form, 'organisation');
  return {
    ok: true,
    id,
    body: {
      round: text(form, 'round') === '2' ? 2 : 1,
      kind,
      title,
      organisation: org === '' ? null : org,
      start,
      end: current ? null : end,
      isCurrent: current,
      ...(form.get('aboutWork') === '1' ? { aboutWork: true as const } : {}),
      facts,
    },
  };
}

/** The same values with every text replaced by what the screen would keep. */
async function cleaned(values: Record<string, string>): Promise<Record<string, string>> {
  const out = new Map<string, string>();
  for (const [k, v] of Object.entries(values))
    out.set(
      k,
      k === 'title' || k === 'organisation' || k.startsWith('line-') ? await offered(v) : v,
    );
  return Object.fromEntries(out);
}

/** "These are right": one transaction in the API writes the entry and its lines (D8). */
export async function confirmNoteAction(
  _prev: NoteFormState,
  form: FormData,
): Promise<NoteFormState> {
  await requireSession();
  const values = Object.fromEntries(
    [...form.entries()].filter(
      (e): e is [string, string] => typeof e[1] === 'string' && e[0] !== 'aboutWork',
    ),
  );
  const parsed = parseConfirm(form);
  if (!parsed.ok) return stop(noteFailureText('invalid', 'invalid'), values);
  const out = await confirmNote(await serverDeps(), parsed.id, parsed.body);
  if (out.ok) redirect('/experience/resume');
  if (out.code === 'screen_unsure')
    return { error: ABOUT_WORK_QUESTION, askAboutWork: true, values };
  // Offer every text without the part the screen would cut; nothing says what was cut.
  if (out.code === 'screen_cut')
    return stop(
      'We took out a part that cannot be saved. Please read it again and press once more.',
      await cleaned(values),
    );
  return refused(out, values);
}
