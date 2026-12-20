/**
 * Repository for resume imports and the experience bank (T-203, docs/design/T-203.md sections 2,
 * 3 and 8). The caller opens the transaction: API calls run in `withUserTx`, workflow steps in
 * `withSystemTx` scope `workflow_step` for the import's owner, so RLS applies to both.
 *
 * Foreign keys ignore RLS, so no id that ends up in a reference column comes from a client without
 * an ownership check here: `file_id` must be a resume file the caller can see, and every
 * `source_import_id` and `experience_item_id` a merge writes is taken from rows loaded in the same
 * transaction (watchdog review item 1).
 */
import { and, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import {
  experienceFacts,
  experienceItems,
  projects,
  resumeImports,
  skills,
  type RESUME_IMPORT_ERRORS,
  type RESUME_IMPORT_STATUSES,
} from './schema/experience.js';
import { users } from './schema/identity.js';
import { files } from './schema/storage.js';
import type { Encrypted } from './codecs/encrypted.js';
import type { WrappedKey } from './schema/columns.js';
import { enqueueOutbox } from './outbox.js';
import type { Tx } from './tx.js';

export type ResumeImportStatus = (typeof RESUME_IMPORT_STATUSES)[number];
export type ResumeImportError = (typeof RESUME_IMPORT_ERRORS)[number];

/** A reference the caller does not own (or that does not exist): never reveals which. */
export class InvalidReferenceError extends Error {
  readonly code = 'invalid_reference';
  constructor(what: string) {
    super(`invalid reference: ${what}`);
    this.name = 'InvalidReferenceError';
  }
}

/** The file exists and is the caller's, but its malware scan has not come back clean (yet). */
export class FileNotReadyError extends Error {
  readonly code = 'file_not_ready';
  constructor() {
    super('file not ready');
    this.name = 'FileNotReadyError';
  }
}

/** The encryption binding of an import's extracted text; workers and the API must use the same one. */
export const resumeTextRef = (userId: string, importId: string) => ({
  userId,
  table: 'resume_imports',
  column: 'enc_extracted_text',
  rowId: importId,
});

export interface ResumeImportRow {
  readonly id: string;
  readonly userId: string;
  readonly fileId: string | null;
  readonly status: ResumeImportStatus;
  readonly errorCode: ResumeImportError | null;
  readonly textSha256: string | null;
  readonly textLength: number | null;
  readonly nameCheck: 'match' | 'mismatch' | 'not_found' | null;
  readonly stats: Record<string, number | string> | null;
  readonly createdAt: Date;
}

const importColumns = {
  id: resumeImports.id,
  userId: resumeImports.userId,
  fileId: resumeImports.fileId,
  status: resumeImports.status,
  errorCode: resumeImports.errorCode,
  textSha256: resumeImports.textSha256,
  textLength: resumeImports.textLength,
  nameCheck: resumeImports.nameCheck,
  stats: resumeImports.stats,
  createdAt: resumeImports.createdAt,
};

const asImport = (r: Record<string, unknown>): ResumeImportRow => r as unknown as ResumeImportRow;

/**
 * Creates the import for `fileId`, or returns the existing one (unique per user and file). The file
 * must be visible to the caller's transaction (RLS: their own) and have purpose `resume`; anything
 * else is `invalid_reference`, so another user's file id cannot be attached through the FK. A file
 * whose scan is not clean is `file_not_ready`, and no row is written.
 */
export async function createResumeImport(
  tx: Tx,
  userId: string,
  fileId: string,
): Promise<{ row: ResumeImportRow; created: boolean }> {
  const [file] = await tx
    .select({ id: files.id, purpose: files.purpose, scanStatus: files.scanStatus })
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.userId, userId)));
  if (file?.purpose !== 'resume') throw new InvalidReferenceError('file');
  if (file.scanStatus !== 'clean') throw new FileNotReadyError();
  const inserted = await tx
    .insert(resumeImports)
    .values({ userId, fileId: file.id })
    .onConflictDoNothing()
    .returning(importColumns);
  if (inserted[0]) return { row: asImport(inserted[0]), created: true };
  const [existing] = await tx
    .select(importColumns)
    .from(resumeImports)
    .where(and(eq(resumeImports.userId, userId), eq(resumeImports.fileId, file.id)));
  if (!existing) throw new InvalidReferenceError('file');
  return { row: asImport(existing), created: false };
}

export async function getResumeImport(tx: Tx, id: string): Promise<ResumeImportRow | null> {
  const [row] = await tx.select(importColumns).from(resumeImports).where(eq(resumeImports.id, id));
  return row ? asImport(row) : null;
}

export interface ImportSource {
  readonly importId: string;
  readonly userId: string;
  readonly status: ResumeImportStatus;
  readonly file: {
    readonly id: string;
    readonly objectKey: string;
    readonly purpose: string;
    readonly scanStatus: string | null;
    readonly dekEncrypted: boolean;
    readonly mimeSniffed: string | null;
    readonly ownerId: string;
  } | null;
}

/** The import with its file, for the workflow's `load` step. */
export async function loadImportSource(tx: Tx, importId: string): Promise<ImportSource | null> {
  const [row] = await tx
    .select({
      importId: resumeImports.id,
      userId: resumeImports.userId,
      status: resumeImports.status,
      fileId: files.id,
      objectKey: files.objectKey,
      purpose: files.purpose,
      scanStatus: files.scanStatus,
      dekEncrypted: files.dekEncrypted,
      mimeSniffed: files.mimeSniffed,
      ownerId: files.userId,
    })
    .from(resumeImports)
    .leftJoin(files, eq(files.id, resumeImports.fileId))
    .where(eq(resumeImports.id, importId));
  if (!row) return null;
  return {
    importId: row.importId,
    userId: row.userId,
    status: row.status as ResumeImportStatus,
    file:
      row.fileId === null
        ? null
        : {
            id: row.fileId,
            objectKey: row.objectKey ?? '',
            purpose: row.purpose ?? '',
            scanStatus: row.scanStatus,
            dekEncrypted: row.dekEncrypted ?? false,
            mimeSniffed: row.mimeSniffed,
            ownerId: row.ownerId ?? '',
          },
  };
}

export async function setImportStatus(
  tx: Tx,
  importId: string,
  status: ResumeImportStatus,
  errorCode: ResumeImportError | null = null,
): Promise<void> {
  await tx
    .update(resumeImports)
    .set({ status, errorCode, updatedAt: sql`now()` })
    .where(eq(resumeImports.id, importId));
}

/** Staged text (under a per-import key) is purged this long after it was staged (ADR-0026 amendment). */
export const STAGED_TEXT_TTL_HOURS = 24;

export interface StoredText {
  /** Encrypted with the import's staging key, never the user's DEK (the worker cannot unwrap it). */
  readonly encExtractedText: Encrypted<string>;
  /** The staging key wrapped by the import CMK. */
  readonly wrappedKey: Uint8Array;
  readonly textSha256: string;
  readonly textLength: number;
  readonly nameCheck: 'match' | 'mismatch' | 'not_found';
  readonly extractorVersion: string;
}

export async function storeImportText(tx: Tx, importId: string, t: StoredText): Promise<void> {
  const [owner] = await tx
    .select({ userId: resumeImports.userId })
    .from(resumeImports)
    .where(eq(resumeImports.id, importId));
  if (owner === undefined) throw new Error('resume import not visible');
  // The purge is queued with the staging, so a crash after this commit still ends in a purge.
  await enqueueOutbox(tx, {
    userId: owner.userId,
    topic: 'workflow.resume_import_purge',
    payload: {
      importId,
      userId: owner.userId,
      purgeAfterMs: Date.now() + STAGED_TEXT_TTL_HOURS * 3_600_000,
    },
    idempotencyKey: `resume_import_purge:${importId}`,
  });
  await tx
    .update(resumeImports)
    .set({
      encExtractedText: t.encExtractedText,
      wrappedKey: t.wrappedKey as WrappedKey,
      stagedAt: sql`now()`,
      textSha256: t.textSha256,
      textLength: t.textLength,
      nameCheck: t.nameCheck,
      extractorVersion: t.extractorVersion,
      status: 'parsing',
      updatedAt: sql`now()`,
    })
    .where(eq(resumeImports.id, importId));
}

export interface ImportText {
  readonly enc: Uint8Array;
  /** Set while the text is staged under the import key; null once promoted to the user's DEK. */
  readonly wrappedKey: Uint8Array | null;
}

export async function loadImportText(tx: Tx, importId: string): Promise<ImportText | null> {
  const [row] = await tx
    .select({ enc: resumeImports.encExtractedText, wrappedKey: resumeImports.wrappedKey })
    .from(resumeImports)
    .where(eq(resumeImports.id, importId));
  return row?.enc ? { enc: row.enc, wrappedKey: row.wrappedKey ?? null } : null;
}

/**
 * Replaces staged text with the same text under the user's DEK (the API, which holds it, when the
 * user opens the text). Only when the row still holds the staging key the caller opened, so a
 * concurrent purge or promote wins cleanly. Returns false when nothing was replaced.
 */
export async function promoteImportText(
  tx: Tx,
  importId: string,
  openedKey: Uint8Array,
  enc: Encrypted<string>,
): Promise<boolean> {
  const res = await tx
    .update(resumeImports)
    .set({ encExtractedText: enc, wrappedKey: null, stagedAt: null, updatedAt: sql`now()` })
    .where(
      and(
        eq(resumeImports.id, importId),
        sql`${resumeImports.wrappedKey} = ${Buffer.from(openedKey)}`,
        sql`${resumeImports.stagedAt} > now() - make_interval(hours => ${STAGED_TEXT_TTL_HOURS})`,
      ),
    )
    .returning({ id: resumeImports.id });
  return res.length > 0;
}

/**
 * Drops staged text that was never promoted (the workflow, 24 hours after staging). Promoted text
 * (no staging key) is the user's and stays. Returns true when text was dropped.
 */
export async function purgeStagedImportText(tx: Tx, importId: string): Promise<boolean> {
  const res = await tx
    .update(resumeImports)
    .set({ encExtractedText: null, wrappedKey: null, stagedAt: null, updatedAt: sql`now()` })
    .where(and(eq(resumeImports.id, importId), sql`${resumeImports.wrappedKey} IS NOT NULL`))
    .returning({ id: resumeImports.id });
  return res.length > 0;
}

/** An earlier import of the same text by the same user that already reached review or done. */
export async function findDuplicateImport(
  tx: Tx,
  userId: string,
  textSha256: string,
  excludeId: string,
): Promise<string | null> {
  const [row] = await tx
    .select({ id: resumeImports.id })
    .from(resumeImports)
    .where(
      and(
        eq(resumeImports.userId, userId),
        eq(resumeImports.textSha256, textSha256),
        ne(resumeImports.id, excludeId),
        inArray(resumeImports.status, ['review', 'done']),
      ),
    )
    .orderBy(desc(resumeImports.createdAt))
    .limit(1);
  return row?.id ?? null;
}

export async function finishImport(
  tx: Tx,
  importId: string,
  status: 'review' | 'done',
  stats: Record<string, number | string>,
  promptVersion: string | null,
): Promise<void> {
  await tx
    .update(resumeImports)
    .set({ status, stats, promptVersion, errorCode: null, updatedAt: sql`now()` })
    .where(eq(resumeImports.id, importId));
}

// ---------------------------------------------------------------- merge

export interface BankItem {
  id: string;
  kind: string;
  origin: 'resume' | 'user';
  employer: string | null;
  title: string;
  matchKey: string | null;
  startDate: string | null;
  endDate: string | null;
  location: string | null;
  employmentType: string | null;
  isCurrent: boolean;
}
export interface BankFact {
  id: string;
  itemId: string | null;
  text: string;
  textHash: string | null;
  origin: 'resume' | 'user';
  userEditedAt: Date | null;
}
export interface Bank {
  items: BankItem[];
  facts: BankFact[];
  skillNames: string[];
  projectNames: string[];
}

/** Everything a merge compares against, for one user (RLS-scoped by the caller's transaction). */
export async function loadBank(tx: Tx, userId: string): Promise<Bank> {
  const items = await tx
    .select({
      id: experienceItems.id,
      kind: experienceItems.kind,
      origin: experienceItems.origin,
      employer: experienceItems.employer,
      title: experienceItems.title,
      matchKey: experienceItems.matchKey,
      startDate: experienceItems.startDate,
      endDate: experienceItems.endDate,
      location: experienceItems.location,
      employmentType: experienceItems.employmentType,
      isCurrent: experienceItems.isCurrent,
    })
    .from(experienceItems)
    .where(eq(experienceItems.userId, userId));
  const facts = await tx
    .select({
      id: experienceFacts.id,
      itemId: experienceFacts.experienceItemId,
      text: experienceFacts.text,
      textHash: experienceFacts.textHash,
      origin: experienceFacts.origin,
      userEditedAt: experienceFacts.userEditedAt,
    })
    .from(experienceFacts)
    .where(eq(experienceFacts.userId, userId));
  const skillRows = await tx
    .select({ name: skills.name })
    .from(skills)
    .where(eq(skills.userId, userId));
  const projectRows = await tx
    .select({ name: projects.name })
    .from(projects)
    .where(eq(projects.userId, userId));
  return {
    items: items.map((i) => ({ ...i, origin: i.origin as 'resume' | 'user' })),
    facts: facts.map((f) => ({ ...f, text: f.text ?? '', origin: f.origin as 'resume' | 'user' })),
    skillNames: skillRows.map((s) => s.name),
    projectNames: projectRows.map((p) => p.name),
  };
}

type Span = readonly [number, number];
interface DateIn {
  date: string;
  precision: 'year' | 'month';
}
interface FactIn {
  text: string;
  metric: { value: number; unit: string } | null;
  tools: string[];
  span: Span;
  textHash: string;
}

/** The shape of `MergePlan` from packages/core (db cannot import core; the worker passes it through). */
export interface MergeInput {
  insertItems: {
    kind: string;
    employer: string | null;
    title: string;
    location: string | null;
    employmentType: string | null;
    start: DateIn | null;
    end: DateIn | null;
    isCurrent: boolean;
    header: Span;
    matchKey: string;
  }[];
  fillItems: {
    id: string;
    set: {
      employer?: string | null;
      location?: string | null;
      employmentType?: string | null;
      start?: DateIn;
      end?: DateIn;
      header?: Span;
      isCurrent?: boolean;
    };
  }[];
  insertFacts: (FactIn & { item: { existing: string } | { inserted: number } })[];
  refreshFactSpans: { id: string; span: Span }[];
  insertSkills: { name: string }[];
  insertProjects: {
    name: string;
    description: string | null;
    url: string | null;
    facts: (FactIn & { rewritten?: boolean })[];
  }[];
}

function factValues(userId: string, importId: string, itemId: string | null, f: FactIn) {
  return {
    userId,
    experienceItemId: itemId,
    text: f.text,
    metricValue: f.metric?.value ?? null,
    metricUnit: f.metric?.unit ?? null,
    tools: f.tools,
    origin: 'resume',
    sourceImportId: importId,
    spanStart: f.span[0],
    spanEnd: f.span[1],
    textHash: f.textHash,
  };
}

/**
 * Applies a merge plan for `importId`. Item ids in the plan are re-checked against the user's own
 * rows in this transaction; an id that is not theirs is `invalid_reference` and nothing is written.
 */
export async function applyMerge(
  tx: Tx,
  userId: string,
  importId: string,
  plan: MergeInput,
): Promise<{ itemIds: string[]; factIds: string[] }> {
  const [own] = await tx
    .select({ id: resumeImports.id })
    .from(resumeImports)
    .where(and(eq(resumeImports.id, importId), eq(resumeImports.userId, userId)));
  if (!own) throw new InvalidReferenceError('import');
  const referenced = [
    ...plan.fillItems.map((f) => f.id),
    ...plan.insertFacts.flatMap((f) => ('existing' in f.item ? [f.item.existing] : [])),
  ];
  const refreshIds = plan.refreshFactSpans.map((r) => r.id);
  if (referenced.length > 0) {
    const mine = await tx
      .select({ id: experienceItems.id })
      .from(experienceItems)
      .where(and(eq(experienceItems.userId, userId), inArray(experienceItems.id, referenced)));
    if (new Set(mine.map((m) => m.id)).size !== new Set(referenced).size)
      throw new InvalidReferenceError('experience item');
  }
  if (refreshIds.length > 0) {
    const mine = await tx
      .select({ id: experienceFacts.id })
      .from(experienceFacts)
      .where(and(eq(experienceFacts.userId, userId), inArray(experienceFacts.id, refreshIds)));
    if (mine.length !== new Set(refreshIds).size) throw new InvalidReferenceError('fact');
  }

  const itemIds: string[] = [];
  for (const it of plan.insertItems) {
    const [row] = await tx
      .insert(experienceItems)
      .values({
        userId,
        kind: it.kind,
        origin: 'resume',
        employer: it.employer,
        title: it.title,
        location: it.location,
        employmentType: it.employmentType,
        startDate: it.start?.date ?? null,
        startPrecision: it.start?.precision ?? null,
        endDate: it.end?.date ?? null,
        endPrecision: it.end?.precision ?? null,
        isCurrent: it.isCurrent,
        sourceImportId: importId,
        headerStart: it.header[0],
        headerEnd: it.header[1],
        matchKey: it.matchKey,
      })
      .returning({ id: experienceItems.id });
    itemIds.push((row as { id: string }).id);
  }
  for (const f of plan.fillItems) {
    const s = f.set;
    await tx
      .update(experienceItems)
      .set({
        ...(s.employer !== undefined ? { employer: s.employer } : {}),
        ...(s.location !== undefined ? { location: s.location } : {}),
        ...(s.employmentType !== undefined ? { employmentType: s.employmentType } : {}),
        ...(s.start ? { startDate: s.start.date, startPrecision: s.start.precision } : {}),
        ...(s.end ? { endDate: s.end.date, endPrecision: s.end.precision } : {}),
        ...(s.isCurrent !== undefined ? { isCurrent: s.isCurrent } : {}),
        ...(s.header
          ? { headerStart: s.header[0], headerEnd: s.header[1], sourceImportId: importId }
          : {}),
        updatedAt: sql`now()`,
      })
      .where(and(eq(experienceItems.id, f.id), eq(experienceItems.userId, userId)));
  }
  const factIds: string[] = [];
  if (plan.insertFacts.length > 0) {
    const rows = await tx
      .insert(experienceFacts)
      .values(
        plan.insertFacts.map((f) =>
          factValues(
            userId,
            importId,
            'existing' in f.item ? f.item.existing : (itemIds[f.item.inserted] ?? null),
            f,
          ),
        ),
      )
      .returning({ id: experienceFacts.id });
    factIds.push(...rows.map((r) => r.id));
  }
  for (const r of plan.refreshFactSpans) {
    await tx
      .update(experienceFacts)
      .set({
        spanStart: r.span[0],
        spanEnd: r.span[1],
        sourceImportId: importId,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(experienceFacts.id, r.id),
          eq(experienceFacts.userId, userId),
          eq(experienceFacts.origin, 'resume'),
          isNull(experienceFacts.userEditedAt),
        ),
      );
  }
  if (plan.insertSkills.length > 0) {
    await tx
      .insert(skills)
      .values(
        plan.insertSkills.map((s) => ({
          userId,
          name: s.name,
          source: 'resume',
          sourceImportId: importId,
        })),
      )
      .onConflictDoNothing();
  }
  for (const p of plan.insertProjects) {
    const ids =
      p.facts.length === 0
        ? []
        : (
            await tx
              .insert(experienceFacts)
              .values(p.facts.map((f) => factValues(userId, importId, null, f)))
              .returning({ id: experienceFacts.id })
          ).map((r) => r.id);
    factIds.push(...ids);
    await tx.insert(projects).values({
      userId,
      name: p.name,
      description: p.description,
      url: p.url,
      factIds: ids,
      sourceImportId: importId,
    });
  }
  return { itemIds, factIds };
}

/** The account names the local resume name check compares with (S2, never sent to a model). */
export async function loadAccountNames(
  tx: Tx,
  userId: string,
): Promise<{ legalName: string | null; displayName: string | null }> {
  const [row] = await tx
    .select({ legalName: users.legalName, displayName: users.displayName })
    .from(users)
    .where(eq(users.id, userId));
  return { legalName: row?.legalName ?? null, displayName: row?.displayName ?? null };
}
