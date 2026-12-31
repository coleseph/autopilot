import { randomUUID } from 'node:crypto';
import {
  AI_CONSENT_VERSION,
  AppError,
  type ExperienceNote,
  type NoteReading,
  type experienceNotesAnswer,
  type experienceNotesConfirm,
  type experienceNotesCreate,
} from '@autopilot/contracts';
import { experienceMatchKey, NOTE_QUESTIONS, screenStartText } from '@autopilot/core';
import { NoteKeyService, type NoteKey, type KeyManagementService } from '@autopilot/crypto';
import {
  aiConsentAllows,
  answerNote,
  createManualFact,
  createManualItem,
  decryptField,
  deleteNote,
  encryptField,
  insertNote,
  loadNote,
  loadCurrentNote,
  NOTE_TTL_HOURS,
  noteReadingRef,
  noteTextRef,
  readAiConsent,
  requestMatchRefresh,
  skipQuestion,
  takeReadyNote,
  type NoteRow,
  type Tx,
} from '@autopilot/db';
import { currentOrigin, writeAudit, type Logger } from '@autopilot/observability';
import { z } from 'zod';
import type { Database, UserTx } from '../deps';
import { checkDates, factHash, screenedMark } from './service';

const db = (tx: UserTx): Tx => tx as Tx;

type Create = z.infer<typeof experienceNotesCreate.body>;
type Answer = z.infer<typeof experienceNotesAnswer.body>;
type Confirm = z.infer<typeof experienceNotesConfirm.body>;

/** The per-note key service: the API makes the key and opens it (ADR-0026 amendment). */
interface NoteKeys {
  create(userId: string, noteId: string): Promise<{ key: NoteKey; wrapped: Uint8Array }>;
  open(userId: string, noteId: string, wrapped: Uint8Array): Promise<NoteKey>;
}

/** The seam the note routes use; tests may inject a fake. */
export interface NotesService {
  ownsNote(tx: UserTx, userId: string, noteId: string): Promise<boolean>;
  create(userId: string, input: Create): Promise<ExperienceNote>;
  current(userId: string): Promise<ExperienceNote | null>;
  answer(userId: string, noteId: string, input: Answer): Promise<ExperienceNote>;
  confirm(
    userId: string,
    noteId: string,
    input: Confirm,
  ): Promise<{ itemId: string; factIds: string[] }>;
  delete(tx: UserTx, userId: string, noteId: string): Promise<void>;
}

export interface NotesServiceOptions {
  readonly db: Database;
  /** Without it the routes answer `unavailable`: no key, no draft. */
  readonly noteKeys?: NoteKeys;
  readonly logger?: Logger;
}

const NoteDate = z.object({ date: z.iso.date(), precision: z.enum(['year', 'month']) });
/** What the worker stores under `enc_reading` (apps/workers experience-notes StoredReading). */
const StoredReading = z.object({
  title: z.string().nullable(),
  organisation: z.string().nullable(),
  start: NoteDate.nullable(),
  end: z.union([NoteDate, z.literal('present')]).nullable(),
  facts: z.array(
    z.object({
      text: z.string(),
      about: z.enum(['did', 'result']),
      metric: z.object({ value: z.number(), unit: z.string() }).nullable(),
      tools: z.array(z.string()),
    }),
  ),
});
type StoredReading = z.infer<typeof StoredReading>;

const conflict = (code: string, message: string) =>
  new AppError('conflict', message, [{ path: '', code }]);
const changed = () => conflict('note_changed', 'The note changed; reload it');
const notFound = () => new AppError('not_found', 'note not found');
/** The one answer for text the screen could not cut cleanly: the page opens the by-hand form. */
const writeByHand = () =>
  new AppError('invalid_request', 'Write this one by hand', [
    { path: 'text', code: 'write_by_hand' },
  ]);

/** D3: the screen runs first; only its output goes further. Nothing about a cut is kept. */
function screen(raw: string): string {
  const r = screenStartText(raw);
  if (r.result === 'unsure' || r.text.trim() === '') throw writeByHand();
  return r.text;
}

function view(row: NoteRow, text: string, stored: StoredReading | null): ExperienceNote {
  const reading: NoteReading | null =
    stored === null
      ? null
      : { ...stored, facts: stored.facts.map((f, ref) => ({ ref, text: f.text, about: f.about })) };
  return {
    id: row.id,
    label: row.label,
    status: row.status,
    round: row.round,
    question: row.status === 'question' && row.asked !== null ? NOTE_QUESTIONS[row.asked] : null,
    errorCode: row.errorCode,
    text,
    reading,
    expiresAt: new Date(row.createdAt.getTime() + NOTE_TTL_HOURS * 3_600_000).toISOString(),
  };
}

/** Item kind per label is the page's default (D7); the person may choose another heading. */
const PART_TIME = 'part_time';

/** The shared reads every note step uses; KMS is called here, between short transactions. */
function makeContext(opts: NotesServiceOptions) {
  const keys = (): NoteKeys => {
    if (opts.noteKeys === undefined) throw new AppError('unavailable', 'notes are not configured');
    return opts.noteKeys;
  };

  async function open(row: NoteRow): Promise<{ text: string; stored: StoredReading | null }> {
    const key = await keys().open(row.userId, row.id, row.wrappedKey);
    try {
      const text = decryptField<string>(key, noteTextRef(row.userId, row.id), row.encText);
      const stored =
        row.encReading === null
          ? null
          : StoredReading.parse(
              JSON.parse(
                decryptField<string>(key, noteReadingRef(row.userId, row.id), row.encReading),
              ),
            );
      return { text, stored };
    } finally {
      key.destroy();
    }
  }

  const load = (userId: string, noteId: string): Promise<NoteRow | null> =>
    opts.db.withUserTx(userId, async (tx) => {
      const row = await loadNote(db(tx), noteId);
      return row?.userId === userId ? row : null;
    });

  async function viewOf(userId: string, noteId: string): Promise<ExperienceNote> {
    const row = await load(userId, noteId);
    if (row === null) throw notFound();
    const { text, stored } = await open(row);
    return view(row, text, stored);
  }

  /** D2: the consent is read with FOR SHARE in the transaction that writes, so a withdrawal waits. */
  async function requireConsent(tx: Tx, userId: string): Promise<void> {
    if (!aiConsentAllows(await readAiConsent(tx, userId, true), AI_CONSENT_VERSION))
      throw conflict('ai_consent_required', 'Allow AI first');
  }

  return { opts, keys, open, load, viewOf, requireConsent };
}
type Ctx = ReturnType<typeof makeContext>;

async function createNote(c: Ctx, userId: string, input: Create): Promise<ExperienceNote> {
  const words = screen(input.text);
  const id = randomUUID();
  const { key, wrapped } = await c.keys().create(userId, id);
  let encText;
  try {
    encText = encryptField(key, noteTextRef(userId, id), words);
  } finally {
    key.destroy();
  }
  const row = await c.opts.db.withUserTx(userId, async (txh) => {
    const tx = db(txh);
    await c.requireConsent(tx, userId);
    const ok = await insertNote(
      tx,
      { id, userId, label: input.label, encText, wrappedKey: wrapped },
      currentOrigin(),
    );
    if (!ok) throw conflict('note_open', 'You already have a note open');
    return loadNote(tx, id);
  });
  if (row === null) throw new AppError('internal', 'note vanished after insert');
  return view(row, words, null);
}

async function answerRound(
  c: Ctx,
  userId: string,
  noteId: string,
  input: Answer,
): Promise<ExperienceNote> {
  const row = await c.load(userId, noteId);
  if (row === null) throw notFound();
  if (row.status !== 'question' || row.round !== 1) throw changed();
  const { text, stored } = await c.open(row);
  if (input.skip === true) {
    const ok = await c.opts.db.withUserTx(userId, (tx) =>
      skipQuestion(db(tx), noteId, (stored?.facts.length ?? 0) > 0),
    );
    if (!ok) throw changed();
    return c.viewOf(userId, noteId);
  }
  const added = screen(input.text ?? '');
  const key = await c.keys().open(userId, noteId, row.wrappedKey);
  let encText;
  try {
    encText = encryptField(key, noteTextRef(userId, noteId), `${text}\n${added}`);
  } finally {
    key.destroy();
  }
  const ok = await c.opts.db.withUserTx(userId, async (txh) => {
    const tx = db(txh);
    await c.requireConsent(tx, userId);
    return answerNote(tx, { id: noteId, userId }, encText, currentOrigin());
  });
  if (!ok) throw changed();
  return c.viewOf(userId, noteId);
}

/** D8 step 3: an unchanged line keeps what we read; a changed one keeps only the tools its new text
 * names, and no metric. Both come from the stored reading, never from the body. */
function confirmedLines(stored: StoredReading, input: Confirm) {
  return input.facts.map((f) => {
    const read = f.ref === undefined ? undefined : stored.facts[f.ref];
    if (f.ref !== undefined && read === undefined)
      throw new AppError('invalid_request', 'Unknown line', [{ path: 'facts', code: 'bad_ref' }]);
    const same = read !== undefined && read.text === f.text;
    const lower = f.text.toLowerCase();
    return {
      text: f.text,
      metric: same ? read.metric : null,
      tools:
        read === undefined ? [] : read.tools.filter((t) => same || lower.includes(t.toLowerCase())),
    };
  });
}

function confirmedItem(row: NoteRow, input: Confirm) {
  return {
    kind: input.kind,
    title: input.title,
    employer: input.organisation,
    start: input.start,
    end: input.end,
    isCurrent: input.isCurrent,
    ...(row.label === 'part_time_job' && input.kind === 'role'
      ? { employmentType: PART_TIME }
      : {}),
    // D11: the same screen as the by-hand writes, on the title and the organisation.
    aboutWorkHash: screenedMark([input.title, input.organisation], input.aboutWork, 'title'),
  };
}

async function confirmNote(
  c: Ctx,
  userId: string,
  noteId: string,
  input: Confirm,
): Promise<{ itemId: string; factIds: string[] }> {
  const row = await c.load(userId, noteId);
  if (row === null) throw notFound();
  if (row.status !== 'ready' || row.round !== input.round) throw changed();
  const { stored } = await c.open(row);
  if (stored === null) throw changed();
  const lines = confirmedLines(stored, input);
  // D11: and on every line.
  const marks = lines.map((l) => screenedMark([l.text], input.aboutWork, 'text'));
  const itemFields = confirmedItem(row, input);
  checkDates(itemFields);
  return c.opts.db.withUserTx(userId, async (txh) => {
    const tx = db(txh);
    if (!(await takeReadyNote(tx, noteId, input.round))) throw changed();
    const itemId = await createManualItem(
      tx,
      userId,
      itemFields,
      experienceMatchKey(input.organisation, input.title),
    );
    const factIds: string[] = [];
    for (const [i, l] of lines.entries())
      factIds.push(
        await createManualFact(tx, userId, {
          itemId,
          text: l.text,
          textHash: factHash(l.text),
          aboutWorkHash: marks[i] ?? null,
          metric: l.metric,
          tools: l.tools,
        }),
      );
    await requestMatchRefresh(tx, userId, 'all');
    await writeAudit(
      tx,
      {
        userId,
        actor: `user:${userId}`,
        action: 'experience.note_confirmed',
        target: { type: 'experience_note', id: itemId },
      },
      c.opts.logger,
    );
    return { itemId, factIds };
  });
}

export function createNotesService(opts: NotesServiceOptions): NotesService {
  const c = makeContext(opts);
  return {
    async ownsNote(tx, userId, noteId) {
      return (await loadNote(db(tx), noteId))?.userId === userId;
    },
    create: (userId, input) => createNote(c, userId, input),
    async current(userId) {
      const row = await opts.db.withUserTx(userId, (tx) => loadCurrentNote(db(tx), userId));
      if (row === null) return null;
      const { text, stored } = await c.open(row);
      return view(row, text, stored);
    },
    answer: (userId, noteId, input) => answerRound(c, userId, noteId, input),
    confirm: (userId, noteId, input) => confirmNote(c, userId, noteId, input),
    async delete(tx, userId, noteId) {
      const row = await loadNote(db(tx), noteId);
      if (row?.userId !== userId || !(await deleteNote(db(tx), noteId))) throw notFound();
    },
  };
}

/** Part of the API's dependencies: the notes service exists only when the import key is set. */
export function notesDeps(
  db: Database,
  kms: KeyManagementService,
  importKeyId: string | undefined,
  logger: Logger,
): { experienceNotes?: NotesService } {
  if (importKeyId === undefined) return {};
  return {
    experienceNotes: createNotesService({
      db,
      noteKeys: new NoteKeyService(kms, importKeyId),
      logger,
    }),
  };
}
