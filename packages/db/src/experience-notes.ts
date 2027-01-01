/**
 * Repository for the draft of "start without a resume" (T-741, docs/design/T-741.md D1, D8, D10).
 * The caller opens the transaction: API calls run in `withUserTx`, workflow steps in `withSystemTx`
 * scope `workflow_step` for the note's owner, so RLS applies to both. The words and the reading are
 * encrypted by the caller with the note's own key (packages/crypto `NoteKeyService`); nothing here
 * decrypts, and nothing here logs a value.
 */
import type { TraceOrigin } from '@autopilot/contracts';
import { and, eq, sql } from 'drizzle-orm';
import type { Encrypted } from './codecs/encrypted.js';
import { enqueueOutbox } from './outbox.js';
import {
  experienceNotes,
  type EXPERIENCE_NOTE_ERRORS,
  type EXPERIENCE_NOTE_LABELS,
  type EXPERIENCE_NOTE_STATUSES,
} from './schema/experience.js';
import type { WrappedKey } from './schema/columns.js';
import type { Tx } from './tx.js';

export type NoteLabel = (typeof EXPERIENCE_NOTE_LABELS)[number];
export type NoteStatus = (typeof EXPERIENCE_NOTE_STATUSES)[number];
export type NoteError = (typeof EXPERIENCE_NOTE_ERRORS)[number];

/** An unconfirmed note is kept this long at most (D10). */
export const NOTE_TTL_HOURS = 24;

export interface NoteRow {
  readonly id: string;
  readonly userId: string;
  readonly label: NoteLabel;
  readonly status: NoteStatus;
  readonly round: 1 | 2;
  readonly asked: 'did' | 'result' | null;
  readonly errorCode: NoteError | null;
  readonly encText: Uint8Array;
  readonly encReading: Uint8Array | null;
  readonly wrappedKey: Uint8Array;
  readonly createdAt: Date;
}

const columns = {
  id: experienceNotes.id,
  userId: experienceNotes.userId,
  label: experienceNotes.label,
  status: experienceNotes.status,
  round: experienceNotes.round,
  asked: experienceNotes.asked,
  errorCode: experienceNotes.errorCode,
  encText: experienceNotes.encText,
  encReading: experienceNotes.encReading,
  wrappedKey: experienceNotes.wrappedKey,
  createdAt: experienceNotes.createdAt,
};

const asRow = (r: {
  [K in keyof typeof columns]: unknown;
}): NoteRow => r as NoteRow;

/** The outbox key of one read: a second press of the same round queues nothing twice. */
export const noteReadKey = (noteId: string, round: 1 | 2): string =>
  `experience_note:${noteId}:${String(round)}`;

/**
 * Inserts the person's one open note and queues, in the same transaction, its first read and its
 * purge 24 hours later. Returns false when the person already has an open note (nothing is written).
 */
export async function insertNote(
  tx: Tx,
  n: {
    readonly id: string;
    readonly userId: string;
    readonly label: NoteLabel;
    readonly encText: Encrypted<string>;
    readonly wrappedKey: Uint8Array;
  },
  trace: TraceOrigin,
): Promise<boolean> {
  const rows = await tx
    .insert(experienceNotes)
    .values({
      id: n.id,
      userId: n.userId,
      label: n.label,
      encText: n.encText,
      wrappedKey: n.wrappedKey as WrappedKey,
    })
    .onConflictDoNothing({ target: experienceNotes.userId })
    .returning({ id: experienceNotes.id });
  if (rows.length === 0) return false;
  await enqueueOutbox(tx, {
    userId: n.userId,
    topic: 'workflow.experience_note_purge',
    payload: {
      noteId: n.id,
      userId: n.userId,
      purgeAfterMs: Date.now() + NOTE_TTL_HOURS * 3_600_000,
    },
    trace,
    idempotencyKey: `experience_note_purge:${n.id}`,
  });
  await queueRead(tx, n.userId, n.id, 1, trace);
  return true;
}

async function queueRead(
  tx: Tx,
  userId: string,
  noteId: string,
  round: 1 | 2,
  trace: TraceOrigin,
): Promise<void> {
  await enqueueOutbox(tx, {
    userId,
    topic: 'workflow.experience_note_read',
    payload: { noteId, userId, round },
    trace,
    idempotencyKey: noteReadKey(noteId, round),
  });
}

export async function loadNote(tx: Tx, noteId: string): Promise<NoteRow | null> {
  const [row] = await tx
    .select(columns)
    .from(experienceNotes)
    .where(eq(experienceNotes.id, noteId));
  return row === undefined ? null : asRow(row);
}

/** The person's open note, if any. Under user RLS the user id is also the scope. */
export async function loadCurrentNote(tx: Tx, userId: string): Promise<NoteRow | null> {
  const [row] = await tx
    .select(columns)
    .from(experienceNotes)
    .where(eq(experienceNotes.userId, userId));
  return row === undefined ? null : asRow(row);
}

const reading = (noteId: string, round: 1 | 2) =>
  and(
    eq(experienceNotes.id, noteId),
    eq(experienceNotes.round, round),
    eq(experienceNotes.status, 'reading'),
  );

/**
 * The worker's write (D3 of the worker section): only while the note is still in this round and
 * still `reading`. A deleted or answered note changes no row, so nothing is written after a delete.
 */
export async function finishNoteRead(
  tx: Tx,
  noteId: string,
  round: 1 | 2,
  r: {
    readonly status: 'question' | 'ready';
    readonly asked: 'did' | 'result' | null;
    readonly encReading: Encrypted<string>;
    readonly promptVersion: string;
  },
): Promise<boolean> {
  const rows = await tx
    .update(experienceNotes)
    .set({
      status: r.status,
      asked: r.asked,
      encReading: r.encReading,
      promptVersion: r.promptVersion,
    })
    .where(reading(noteId, round))
    .returning({ id: experienceNotes.id });
  return rows.length > 0;
}

/** Ends a read as failed with a code, with no text; the same guard as `finishNoteRead`. */
export async function failNoteRead(
  tx: Tx,
  noteId: string,
  round: 1 | 2,
  code: NoteError,
): Promise<boolean> {
  const rows = await tx
    .update(experienceNotes)
    .set({ status: 'failed', errorCode: code })
    .where(reading(noteId, round))
    .returning({ id: experienceNotes.id });
  return rows.length > 0;
}

/**
 * The answer to the one question (D6): the whole text, with the answer added as a new line, is read
 * again as round 2. Only a round-1 note that is waiting on a question takes it, so a third call
 * cannot happen. Returns false when the note changed.
 */
export async function answerNote(
  tx: Tx,
  note: { readonly id: string; readonly userId: string },
  encText: Encrypted<string>,
  trace: TraceOrigin,
): Promise<boolean> {
  const rows = await tx
    .update(experienceNotes)
    .set({ encText, round: 2, status: 'reading', encReading: null })
    .where(
      and(
        eq(experienceNotes.id, note.id),
        eq(experienceNotes.round, 1),
        eq(experienceNotes.status, 'question'),
      ),
    )
    .returning({ id: experienceNotes.id });
  if (rows.length === 0) return false;
  await queueRead(tx, note.userId, note.id, 2, trace);
  return true;
}

/**
 * "I'd rather not say" (D6): goes on with what there is, with no model call. With no line read at
 * all there is nothing to go on with, so it ends as `nothing_found` (the page offers the by-hand form).
 */
export async function skipQuestion(tx: Tx, noteId: string, hasLines: boolean): Promise<boolean> {
  const rows = await tx
    .update(experienceNotes)
    .set(
      hasLines
        ? { round: 2, status: 'ready', asked: null }
        : { round: 2, status: 'failed', asked: null, errorCode: 'nothing_found' },
    )
    .where(
      and(
        eq(experienceNotes.id, noteId),
        eq(experienceNotes.round, 1),
        eq(experienceNotes.status, 'question'),
      ),
    )
    .returning({ id: experienceNotes.id });
  return rows.length > 0;
}

/**
 * Confirming (D8 step 1): takes the note out in the same transaction that writes the entry. No row
 * means the note changed or is gone, so a second press writes nothing twice.
 */
export async function takeReadyNote(tx: Tx, noteId: string, round: 1 | 2): Promise<boolean> {
  const rows = await tx
    .delete(experienceNotes)
    .where(
      and(
        eq(experienceNotes.id, noteId),
        eq(experienceNotes.round, round),
        eq(experienceNotes.status, 'ready'),
      ),
    )
    .returning({ id: experienceNotes.id });
  return rows.length > 0;
}

/** Deleting the draft (D10): the words, the reading and the wrapped key go together. */
export async function deleteNote(tx: Tx, noteId: string): Promise<boolean> {
  const rows = await tx
    .delete(experienceNotes)
    .where(eq(experienceNotes.id, noteId))
    .returning({ id: experienceNotes.id });
  return rows.length > 0;
}

/** The purge workflow's delete: only a note that is still past its 24 hours. */
export async function purgeExpiredNote(tx: Tx, noteId: string): Promise<boolean> {
  const rows = await tx
    .delete(experienceNotes)
    .where(
      and(
        eq(experienceNotes.id, noteId),
        sql`${experienceNotes.createdAt} <= now() - make_interval(hours => ${NOTE_TTL_HOURS})`,
      ),
    )
    .returning({ id: experienceNotes.id });
  return rows.length > 0;
}
