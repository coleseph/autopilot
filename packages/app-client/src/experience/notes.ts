/**
 * Calls for "start without a resume" (T-741, docs/design/T-741.md): the draft note, its one
 * question, confirming, and the first resume made from confirmed facts. Failures carry the API's
 * first detail code (`ai_consent_required`, `note_changed`, `write_by_hand`, `screen_unsure`, ...)
 * and nothing else: the words and the lines are the person's S2 data, rendered and never logged.
 */
import {
  ApiError,
  callRoute,
  experienceNotesAnswer,
  experienceNotesConfirm,
  experienceNotesCreate,
  experienceNotesCurrent,
  experienceNotesDelete,
  experienceResumeFile,
  experienceResumeGet,
  experienceScreen,
  type ExperienceNote,
  type FirstResume,
  type NoteConfirmBody,
  type NoteLabel,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { FailureReason } from '../outcome.js';

export type NoteOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: FailureReason; readonly code: string | null };

async function withCode<T>(
  call: Call,
  run: (opts: Parameters<Parameters<Call>[0]>[0]) => Promise<T>,
): Promise<NoteOutcome<T>> {
  let code: string | null = null;
  const out = await call(async (opts) => {
    try {
      return await run(opts);
    } catch (err) {
      if (err instanceof ApiError) code = err.body.error.details?.[0]?.code ?? null;
      throw err;
    }
  });
  return out.ok ? out : { ok: false, reason: out.reason, code };
}

export function startNote(
  call: Call,
  body: { label: NoteLabel; text: string },
): Promise<NoteOutcome<ExperienceNote>> {
  return withCode(call, (opts) => callRoute(experienceNotesCreate, { body }, opts));
}

export function loadCurrentNote(call: Call): Promise<NoteOutcome<ExperienceNote | null>> {
  return withCode(call, async (opts) => (await callRoute(experienceNotesCurrent, {}, opts)).note);
}

export function answerNote(
  call: Call,
  noteId: string,
  body: { text: string } | { skip: true },
): Promise<NoteOutcome<ExperienceNote>> {
  return withCode(call, (opts) =>
    callRoute(
      experienceNotesAnswer,
      { params: { noteId }, body: { round: 1 as const, ...body } },
      opts,
    ),
  );
}

export type ConfirmBody = NoteConfirmBody;

export function confirmNote(
  call: Call,
  noteId: string,
  body: ConfirmBody,
): Promise<NoteOutcome<{ itemId: string; factIds: string[] }>> {
  return withCode(call, (opts) =>
    callRoute(experienceNotesConfirm, { params: { noteId }, body }, opts),
  );
}

export function deleteNote(call: Call, noteId: string): Promise<NoteOutcome<{ deleted: true }>> {
  return withCode(call, (opts) => callRoute(experienceNotesDelete, { params: { noteId } }, opts));
}

export function loadFirstResume(call: Call): Promise<NoteOutcome<FirstResume>> {
  return withCode(call, (opts) => callRoute(experienceResumeGet, {}, opts));
}

export type FirstResumeFile = Awaited<ReturnType<typeof fetchFile>>;
const fetchFile = (opts: Parameters<Parameters<Call>[0]>[0], format: 'pdf' | 'docx') =>
  callRoute(experienceResumeFile, { query: { format } }, opts);

/** 409 `no_confirmed_facts` and `name_missing` come back as `code`; the page words them. */
export function loadFirstResumeFile(
  call: Call,
  format: 'pdf' | 'docx',
): Promise<NoteOutcome<FirstResumeFile>> {
  return withCode(call, (opts) => fetchFile(opts, format));
}

/** D11: the text without the part the screen cut, for the page to offer. Pure on the server. */
export function screenNoteText(
  call: Call,
  text: string,
): Promise<NoteOutcome<{ result: 'clean' | 'cut' | 'unsure'; text: string }>> {
  return withCode(call, (opts) => callRoute(experienceScreen, { body: { text } }, opts));
}
