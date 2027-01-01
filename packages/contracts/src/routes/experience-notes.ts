import { z } from 'zod';
import { Id, strict } from '../common';
import { defineContract, type AuthPolicy } from '../route';

/**
 * "Start without a resume" note routes (T-741, docs/design/T-741.md D1 to D8, section 3). One open
 * draft per person: the words, what we read from them and the one question live in
 * `experience_notes` until "These are right". Every route is for the signed-in owner. The words
 * and the lines are returned only to their owner and are never logged.
 */

/** Mirrors packages/db EXPERIENCE_NOTE_LABELS; a db unit test keeps the two equal. */
export const NoteLabel = z.enum([
  'class_project',
  'part_time_job',
  'club',
  'volunteering',
  'other',
]);
export type NoteLabel = z.infer<typeof NoteLabel>;

/** Mirrors packages/db EXPERIENCE_NOTE_STATUSES and _ERRORS. */
export const NoteStatus = z.enum(['reading', 'question', 'ready', 'failed']);
export const NoteError = z.enum(['nothing_found', 'read_failed', 'over_budget']);

const NoteDate = z.object({ date: z.iso.date(), precision: z.enum(['year', 'month']) });

/** What was read: only values that passed `validateNote`. */
export const NoteReading = z.object({
  title: z.string().nullable(),
  organisation: z.string().nullable(),
  start: NoteDate.nullable(),
  end: z.union([NoteDate, z.literal('present')]).nullable(),
  facts: z.array(
    z.object({
      /** Position in the reading; the confirm step names a line by it. */
      ref: z.int().min(0).max(7),
      text: z.string(),
      about: z.enum(['did', 'result']),
    }),
  ),
});
export type NoteReading = z.infer<typeof NoteReading>;

export const ExperienceNote = z.object({
  id: Id,
  label: NoteLabel,
  status: NoteStatus,
  round: z.union([z.literal(1), z.literal(2)]),
  /** The fixed question text when `status` is `question`. */
  question: z.string().nullable(),
  errorCode: NoteError.nullable(),
  /** The screened words, opened for their owner. */
  text: z.string(),
  reading: NoteReading.nullable(),
  /** When the draft goes (24 hours after it began). */
  expiresAt: z.iso.datetime(),
});
export type ExperienceNote = z.infer<typeof ExperienceNote>;

const AUTH: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };
const noteOwner: AuthPolicy = {
  kind: 'owner',
  audiences: ['web'],
  resource: 'experience_note',
  idParam: 'noteId',
};
const NoteParams = strict({ noteId: Id });

/** Answers 409 `ai_consent_required` without consent, 400 `screen_unsure` when the screen is unsure. */
export const experienceNotesCreate = defineContract({
  id: 'experience.notesCreate',
  method: 'POST',
  path: '/v1/experience/notes',
  body: strict({ label: NoteLabel, text: z.string().trim().min(1).max(1500) }),
  response: ExperienceNote,
  auth: AUTH,
  rateLimit: 'llm',
  // Opens a new key at KMS before the insert: no I/O inside the request transaction.
  externalIo: true,
});

export const experienceNotesCurrent = defineContract({
  id: 'experience.notesCurrent',
  method: 'GET',
  path: '/v1/experience/notes/current',
  response: z.object({ note: ExperienceNote.nullable() }),
  auth: AUTH,
  externalIo: true,
});

/** The answer to the one question, or "I'd rather not say". Round 1 only; a third call cannot happen. */
export const experienceNotesAnswer = defineContract({
  id: 'experience.notesAnswer',
  method: 'POST',
  path: '/v1/experience/notes/:noteId/answer',
  params: NoteParams,
  body: strict({
    round: z.literal(1),
    text: z.string().trim().min(1).max(400).optional(),
    skip: z.literal(true).optional(),
  }).refine((b) => (b.text === undefined) !== (b.skip === undefined), {
    error: 'give either text or skip',
  }),
  response: ExperienceNote,
  auth: noteOwner,
  rateLimit: 'llm',
  externalIo: true,
});

const ConfirmLine = strict({
  /** The reading's line this one began as; none for a line the person added. */
  ref: z.int().min(0).max(7).optional(),
  text: z.string().trim().min(3).max(500),
});

export const experienceNotesConfirm = defineContract({
  id: 'experience.notesConfirm',
  method: 'POST',
  path: '/v1/experience/notes/:noteId/confirm',
  params: NoteParams,
  body: strict({
    round: z.union([z.literal(1), z.literal(2)]),
    kind: z.enum(['role', 'education', 'volunteer', 'project']),
    title: z.string().trim().min(1).max(200),
    organisation: z.string().trim().min(1).max(200).nullable(),
    start: NoteDate.nullable(),
    end: NoteDate.nullable(),
    isCurrent: z.boolean(),
    aboutWork: z.literal(true).optional(),
    facts: z.array(ConfirmLine).min(1).max(12),
  }),
  response: z.object({ itemId: Id, factIds: z.array(Id) }),
  auth: noteOwner,
  externalIo: true,
});

export const experienceNotesDelete = defineContract({
  id: 'experience.notesDelete',
  method: 'DELETE',
  path: '/v1/experience/notes/:noteId',
  params: NoteParams,
  response: z.object({ deleted: z.literal(true) }),
  auth: noteOwner,
});

/** The body of the confirm call: the entry, its heading and the lines the person kept. */
export type NoteConfirmBody = z.infer<typeof experienceNotesConfirm.body>;
