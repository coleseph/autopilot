/**
 * Server-side calls for "start without a resume" (T-741). The calls live in
 * `@autopilot/app-client/experience`; web supplies its cookie transport through `call()`. The
 * words and the lines are the person's S2 data: rendered, never logged.
 */
import * as api from '@autopilot/app-client/experience';
import type { Call } from '@autopilot/app-client';
import type { NoteLabel } from '@autopilot/contracts';
import { call, type SupportApiDeps } from './support-api.js';

export type { ConfirmBody, NoteOutcome } from '@autopilot/app-client/experience';

const via =
  (deps: SupportApiDeps): Call =>
  (fn) =>
    call(deps, fn);

export const startNote = (deps: SupportApiDeps, body: { label: NoteLabel; text: string }) =>
  api.startNote(via(deps), body);
export const loadCurrentNote = (deps: SupportApiDeps) => api.loadCurrentNote(via(deps));
export const answerNote = (
  deps: SupportApiDeps,
  noteId: string,
  body: { text: string } | { skip: true },
) => api.answerNote(via(deps), noteId, body);
export const confirmNote = (deps: SupportApiDeps, noteId: string, body: api.ConfirmBody) =>
  api.confirmNote(via(deps), noteId, body);
export const deleteNote = (deps: SupportApiDeps, noteId: string) =>
  api.deleteNote(via(deps), noteId);
export const loadFirstResume = (deps: SupportApiDeps) => api.loadFirstResume(via(deps));
export const loadFirstResumeFile = (deps: SupportApiDeps, format: 'pdf' | 'docx') =>
  api.loadFirstResumeFile(via(deps), format);
export const screenNoteText = (deps: SupportApiDeps, text: string) =>
  api.screenNoteText(via(deps), text);
