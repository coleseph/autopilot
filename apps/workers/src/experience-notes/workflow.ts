/**
 * "Start without a resume" workflows (T-741, docs/design/T-741.md section 3 and D10).
 *
 * `experience.note_read`, started from outbox topic `workflow.experience_note_read` with the key
 * `experience_note:<id>:<round>`. One step: load the note (same round, still `reading`), open the
 * note's own key, call the gateway, check every value against the words in code (`validateNote`),
 * choose the one question (`nextQuestion`), write the reading under the same key and update the row
 * `WHERE id AND round AND status = 'reading'`. Every end sets a status, so a draft never stays in
 * `reading`. The context of the key is built from the row that was loaded, never from the payload.
 *
 * `experience.note_purge`, started from `workflow.experience_note_purge` in the transaction that
 * inserted the note, sleeps until 24 hours after and deletes what is still there.
 *
 * DBOS checkpoints a step's return value, so steps return codes only: the words and the reading stay
 * inside the step (TM-DB-06).
 */
import type { NoteKey } from '@autopilot/crypto';
import { nextQuestion, validateNote } from '@autopilot/core';
import {
  decryptField,
  encryptField,
  failNoteRead,
  finishNoteRead,
  loadNote,
  noteReadingRef,
  noteTextRef,
  purgeExpiredNote,
  deleteNote,
  type DataAccess,
  type NoteError,
  type Tx,
} from '@autopilot/db';
import { isLlmError, readExperienceNote, type Gateway } from '@autopilot/llm-gateway';
import { currentOrigin } from '@autopilot/observability';
import { DBOS } from '@dbos-inc/dbos-sdk';
import { z } from 'zod';
import { defineWorkflow } from '../workflows/define.js';
import { step } from '../workflows/steps.js';

export interface NoteReadDeps {
  readonly data: DataAccess;
  /** Per-note keys under the import CMK (never the user's DEK). The worker only opens them. */
  readonly noteKeys: {
    open(userId: string, noteId: string, wrapped: Uint8Array): Promise<NoteKey>;
  };
  readonly gateway: Gateway;
}

export const NoteReadInput = z.object({
  noteId: z.uuid(),
  userId: z.uuid(),
  round: z.union([z.literal(1), z.literal(2)]),
});
export type NoteReadInput = z.infer<typeof NoteReadInput>;

export type NoteReadOutcome =
  { status: 'question' | 'ready' } | { status: 'failed'; error: NoteError } | { status: 'gone' };

/** What a read step returns. A planned refusal is a value, never a throw, so it is not retried. */
type ReadStepResult = NoteReadOutcome | { status: 'refused'; code: NoteError | 'consent' };

/** What the page shows and the confirm step reads: only values that passed `validateNote`. */
interface StoredReading {
  readonly title: string | null;
  readonly organisation: string | null;
  readonly start: { date: string; precision: string } | null;
  readonly end: { date: string; precision: string } | 'present' | null;
  readonly facts: readonly {
    text: string;
    about: 'did' | 'result';
    metric: { value: number; unit: string } | null;
    tools: readonly string[];
  }[];
}

function toStored(valid: ReturnType<typeof validateNote>): StoredReading {
  return {
    title: valid.title,
    organisation: valid.organisation,
    start: valid.start,
    end: valid.end,
    facts: valid.facts.map(({ text, about, metric, tools }) => ({ text, about, metric, tools })),
  };
}

const sys = (
  deps: NoteReadDeps,
  input: NoteReadInput,
  name: string,
  fn: (tx: Tx) => Promise<unknown>,
) =>
  deps.data.withSystemTx(
    {
      scope: 'workflow_step',
      userId: input.userId,
      reason: `workflow ${DBOS.workflowID ?? ''} experience_note.${name}`.trim(),
      trace: currentOrigin(),
    },
    fn,
  );

function decryptWords(key: NoteKey, input: NoteReadInput, enc: Uint8Array): string {
  try {
    return decryptField<string>(key, noteTextRef(input.userId, input.noteId), enc);
  } finally {
    key.destroy();
  }
}

/** Returns a code only. The model's proposal and the words never leave this function. */
async function readOnce(deps: NoteReadDeps, input: NoteReadInput): Promise<ReadStepResult> {
  const loaded = await deps.data.withSystemTx(
    {
      scope: 'workflow_step',
      userId: input.userId,
      reason: `workflow ${DBOS.workflowID ?? ''} experience_note.load`.trim(),
      trace: currentOrigin(),
    },
    (tx) => loadNote(tx, input.noteId),
  );
  if (loaded?.userId !== input.userId || loaded.round !== input.round) return { status: 'gone' };
  if (loaded.status !== 'reading') return { status: 'gone' };
  const words = decryptWords(
    await deps.noteKeys.open(loaded.userId, loaded.id, loaded.wrappedKey),
    input,
    loaded.encText,
  );
  let out;
  try {
    out = await deps.gateway.run(readExperienceNote, { userId: input.userId }, { words });
  } catch (err) {
    if (isLlmError(err) && err.code === 'consent_required')
      return { status: 'refused', code: 'consent' };
    if (isLlmError(err) && err.code === 'over_budget')
      return { status: 'refused', code: 'over_budget' };
    // Unexpected: throw so the step retries; when the tries are used up the workflow fails the note.
    throw new Error('read_failed', { cause: err });
  }
  const valid = validateNote(out.output, words);
  if (valid.facts.length === 0 && input.round === 2)
    return { status: 'refused', code: 'nothing_found' };
  const ask = nextQuestion(valid, input.round);
  // The reading is written under the same key the words are under: open it again for the write.
  const key = await deps.noteKeys.open(loaded.userId, loaded.id, loaded.wrappedKey);
  let encReading;
  try {
    encReading = encryptField(
      key,
      noteReadingRef(input.userId, input.noteId),
      JSON.stringify(toStored(valid)),
    );
  } finally {
    key.destroy();
  }
  const wrote = await sys(deps, input, 'write', (tx) =>
    finishNoteRead(tx, input.noteId, input.round, {
      status: ask === null ? 'ready' : 'question',
      asked: ask,
      encReading,
      promptVersion: out.promptVersion,
    }),
  );
  return wrote === true ? { status: ask === null ? 'ready' : 'question' } : { status: 'gone' };
}

/** `variant` only lets tests register several copies with different deps in one process. */
export function registerExperienceNoteRead(deps: NoteReadDeps, variant?: string) {
  const fail = (input: NoteReadInput, code: NoteError) =>
    step('fail', () =>
      sys(deps, input, 'fail', (tx) => failNoteRead(tx, input.noteId, input.round, code)),
    );
  const withdraw = (input: NoteReadInput) =>
    step('withdraw', () => sys(deps, input, 'withdraw', (tx) => deleteNote(tx, input.noteId)));
  return defineWorkflow(
    variant === undefined ? 'experience.note_read' : `experience.note_read.${variant}`,
    NoteReadInput,
    async (input): Promise<NoteReadOutcome> => {
      let result: ReadStepResult;
      try {
        result = await step('read', () => readOnce(deps, input), { retry: { maxAttempts: 2 } });
      } catch {
        // Retries are used up on an unexpected error: the note must not stay in `reading`.
        await fail(input, 'read_failed');
        return { status: 'failed', error: 'read_failed' };
      }
      if (result.status !== 'refused') return result;
      if (result.code === 'consent') {
        // The consent went away between the press and the read: nothing stays (D2).
        await withdraw(input);
        return { status: 'gone' };
      }
      await fail(input, result.code);
      return { status: 'failed', error: result.code };
    },
  );
}

export const NotePurgeInput = z.object({
  noteId: z.uuid(),
  userId: z.uuid(),
  purgeAfterMs: z.int().positive(),
});
export type NotePurgeInput = z.infer<typeof NotePurgeInput>;

/** Deletes an unconfirmed note 24 hours after it was started; the retention rule is the second net. */
export function registerExperienceNotePurge(
  deps: { readonly data: DataAccess; readonly now?: () => Date },
  variant?: string,
) {
  return defineWorkflow(
    variant === undefined ? 'experience.note_purge' : `experience.note_purge.${variant}`,
    NotePurgeInput,
    async ({ noteId, userId, purgeAfterMs }) => {
      const wait = purgeAfterMs - (deps.now?.() ?? new Date()).getTime();
      if (wait > 0) await DBOS.sleepms(wait);
      const purged = await step('purge', () =>
        deps.data.withSystemTx(
          {
            scope: 'workflow_step',
            userId,
            reason: `workflow ${DBOS.workflowID ?? ''} experience_note.purge`.trim(),
            trace: currentOrigin(),
          },
          (tx) => purgeExpiredNote(tx, noteId),
        ),
      );
      return { noteId, purged };
    },
  );
}
