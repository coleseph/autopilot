/**
 * Experience bank reads and user edits (T-203 part 5, docs/design/T-203.md section 3.2). The caller
 * opens `withUserTx`, so RLS limits every statement to the caller's rows; each query also filters
 * on `user_id` so a missing policy would still not leak.
 *
 * The only client-supplied reference that ends up in a foreign key is a manual fact's `itemId`. It
 * is checked against the caller's own items in the same transaction (`invalid_reference`).
 */
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  experienceFacts,
  experienceItems,
  projects,
  resumeImports,
  skills,
} from './schema/experience.js';
import { InvalidReferenceError, STAGED_TEXT_TTL_HOURS } from './experience.js';
import type { Tx } from './tx.js';

export type Origin = 'resume' | 'user';
export type ItemKind = 'role' | 'education' | 'volunteer' | 'project';
export type Precision = 'year' | 'month';

export interface BankViewItem {
  id: string;
  kind: ItemKind;
  origin: Origin;
  employer: string | null;
  title: string;
  location: string | null;
  employmentType: string | null;
  startDate: string | null;
  startPrecision: Precision | null;
  endDate: string | null;
  endPrecision: Precision | null;
  isCurrent: boolean;
}

export interface BankViewFact {
  id: string;
  itemId: string | null;
  text: string;
  metricValue: number | null;
  metricUnit: string | null;
  tools: string[];
  origin: Origin;
  neverUse: boolean;
  isPublic: boolean;
  verifiedAt: Date | null;
  userEditedAt: Date | null;
  sourceImportId: string | null;
  hasSpan: boolean;
}

export interface BankView {
  items: BankViewItem[];
  facts: BankViewFact[];
  projects: {
    id: string;
    name: string;
    description: string | null;
    url: string | null;
    factIds: string[];
    isPublic: boolean;
  }[];
  skills: { id: string; name: string; level: string | null; years: number | null }[];
  /** The newest import that reached review or done; its unverified facts are "new" on the review screen. */
  latestImportId: string | null;
}

const itemColumns = {
  id: experienceItems.id,
  kind: experienceItems.kind,
  origin: experienceItems.origin,
  employer: experienceItems.employer,
  title: experienceItems.title,
  location: experienceItems.location,
  employmentType: experienceItems.employmentType,
  startDate: experienceItems.startDate,
  startPrecision: experienceItems.startPrecision,
  endDate: experienceItems.endDate,
  endPrecision: experienceItems.endPrecision,
  isCurrent: experienceItems.isCurrent,
};

const factColumns = {
  id: experienceFacts.id,
  itemId: experienceFacts.experienceItemId,
  text: experienceFacts.text,
  metricValue: experienceFacts.metricValue,
  metricUnit: experienceFacts.metricUnit,
  tools: experienceFacts.tools,
  origin: experienceFacts.origin,
  neverUse: experienceFacts.neverUse,
  isPublic: experienceFacts.isPublic,
  verifiedAt: experienceFacts.userVerifiedAt,
  userEditedAt: experienceFacts.userEditedAt,
  sourceImportId: experienceFacts.sourceImportId,
  spanStart: experienceFacts.spanStart,
};

type ItemRow = { [K in keyof typeof itemColumns]: unknown };
type FactRow = { [K in keyof typeof factColumns]: unknown };

const asItem = (r: ItemRow): BankViewItem => r as unknown as BankViewItem;
function asFact(r: FactRow): BankViewFact {
  const { spanStart, ...rest } = r;
  // text and tools are nullable columns; the view always carries a string and a list.
  const f = rest as unknown as Omit<BankViewFact, 'hasSpan' | 'text' | 'tools'> & {
    text: string | null;
    tools: string[] | null;
  };
  return { ...f, text: f.text ?? '', tools: f.tools ?? [], hasSpan: spanStart !== null };
}

/** The newest import of the user's that reached review or done. */
export async function latestImportId(tx: Tx, userId: string): Promise<string | null> {
  const [latest] = await tx
    .select({ id: resumeImports.id })
    .from(resumeImports)
    .where(and(eq(resumeImports.userId, userId), inArray(resumeImports.status, ['review', 'done'])))
    .orderBy(desc(resumeImports.createdAt), desc(resumeImports.id))
    .limit(1);
  return latest?.id ?? null;
}

export async function loadBankView(tx: Tx, userId: string): Promise<BankView> {
  const items = await tx
    .select(itemColumns)
    .from(experienceItems)
    .where(eq(experienceItems.userId, userId))
    .orderBy(desc(experienceItems.isCurrent), desc(experienceItems.startDate), experienceItems.id);
  const facts = await tx
    .select(factColumns)
    .from(experienceFacts)
    .where(eq(experienceFacts.userId, userId))
    .orderBy(experienceFacts.spanStart, experienceFacts.id);
  const projectRows = await tx
    .select({
      id: projects.id,
      name: projects.name,
      description: projects.description,
      url: projects.url,
      factIds: projects.factIds,
      isPublic: projects.isPublic,
    })
    .from(projects)
    .where(eq(projects.userId, userId))
    .orderBy(projects.name);
  const skillRows = await tx
    .select({ id: skills.id, name: skills.name, level: skills.level, years: skills.years })
    .from(skills)
    .where(eq(skills.userId, userId))
    .orderBy(skills.name);
  const latest = await latestImportId(tx, userId);
  const factIds = new Set(facts.map((f) => f.id));
  return {
    items: items.map(asItem),
    facts: facts.map(asFact),
    projects: projectRows.map((p) => ({
      ...p,
      factIds: (p.factIds ?? []).filter((id) => factIds.has(id)),
    })),
    skills: skillRows,
    latestImportId: latest,
  };
}

export async function getFact(
  tx: Tx,
  userId: string,
  factId: string,
): Promise<BankViewFact | null> {
  const [row] = await tx
    .select(factColumns)
    .from(experienceFacts)
    .where(and(eq(experienceFacts.id, factId), eq(experienceFacts.userId, userId)));
  return row ? asFact(row) : null;
}

export async function getItem(
  tx: Tx,
  userId: string,
  itemId: string,
): Promise<BankViewItem | null> {
  const [row] = await tx
    .select(itemColumns)
    .from(experienceItems)
    .where(and(eq(experienceItems.id, itemId), eq(experienceItems.userId, userId)));
  return row ? asItem(row) : null;
}

/**
 * What a resume fact's source span points at (ADR-0026 amendment, T-203). The text exists only
 * while it is staged under its import key, for 24 hours; after that (or once purged) the fact
 * keeps its id and provenance and the source answers `expired`.
 */
export type FactSourceRow =
  | {
      readonly kind: 'staged';
      readonly importId: string;
      readonly start: number;
      readonly end: number;
      readonly enc: Uint8Array;
      readonly wrappedKey: Uint8Array;
    }
  | { readonly kind: 'expired'; readonly importId: string };

/** The source of a resume fact, or null when the fact has no import span. */
export async function loadFactSource(
  tx: Tx,
  userId: string,
  factId: string,
): Promise<FactSourceRow | null> {
  const [row] = await tx
    .select({
      importId: resumeImports.id,
      start: experienceFacts.spanStart,
      end: experienceFacts.spanEnd,
      enc: resumeImports.encExtractedText,
      wrappedKey: resumeImports.wrappedKey,
      // Judged by the database clock, the same one the purge and the staging write use.
      fresh: sql<boolean>`coalesce(${resumeImports.stagedAt} > now() - make_interval(hours => ${STAGED_TEXT_TTL_HOURS}), false)`,
    })
    .from(experienceFacts)
    .innerJoin(
      resumeImports,
      and(
        eq(resumeImports.id, experienceFacts.sourceImportId),
        eq(resumeImports.userId, experienceFacts.userId),
      ),
    )
    .where(and(eq(experienceFacts.id, factId), eq(experienceFacts.userId, userId)));
  if (!row || row.start === null || row.end === null) return null;
  if (row.enc === null || row.wrappedKey === null || !row.fresh)
    return { kind: 'expired', importId: row.importId };
  return {
    kind: 'staged',
    importId: row.importId,
    start: row.start,
    end: row.end,
    enc: row.enc,
    wrappedKey: row.wrappedKey,
  };
}

export interface FactPatch {
  /**
   * New text with its normalized hash; sets `user_edited_at` and clears the stale embedding. The
   * mark (T-741 D11) is set only for an unsure text the person confirmed to be about work; any
   * edit replaces it, so an old mark never fits new text.
   */
  text?: { value: string; hash: string; aboutWorkHash?: string | null };
  neverUse?: boolean;
  verified?: boolean;
  isPublic?: boolean;
}

/** Applies a user's edit. Returns false when the fact is not the caller's. */
export async function updateFact(
  tx: Tx,
  userId: string,
  factId: string,
  patch: FactPatch,
): Promise<boolean> {
  const rows = await tx
    .update(experienceFacts)
    .set({
      ...(patch.text
        ? {
            text: patch.text.value,
            textHash: patch.text.hash,
            aboutWorkHash: patch.text.aboutWorkHash ?? null,
            userEditedAt: sql`now()`,
            embedding: null,
          }
        : {}),
      ...(patch.neverUse !== undefined ? { neverUse: patch.neverUse } : {}),
      ...(patch.isPublic !== undefined ? { isPublic: patch.isPublic } : {}),
      ...(patch.verified !== undefined
        ? { userVerifiedAt: patch.verified ? sql`now()` : null }
        : {}),
      updatedAt: sql`now()`,
    })
    .where(and(eq(experienceFacts.id, factId), eq(experienceFacts.userId, userId)))
    .returning({ id: experienceFacts.id });
  return rows.length > 0;
}

/** Hard delete (the user's choice) and removal from the user's project fact lists. */
export async function deleteFact(tx: Tx, userId: string, factId: string): Promise<boolean> {
  const rows = await tx
    .delete(experienceFacts)
    .where(and(eq(experienceFacts.id, factId), eq(experienceFacts.userId, userId)))
    .returning({ id: experienceFacts.id });
  if (rows.length === 0) return false;
  await dropFromProjects(tx, userId, [factId]);
  return true;
}

/** Removes deleted fact ids from the user's project fact lists. */
async function dropFromProjects(tx: Tx, userId: string, factIds: string[]): Promise<void> {
  if (factIds.length === 0) return;
  const ids = sql`array[${sql.join(
    factIds.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;
  await tx
    .update(projects)
    .set({
      factIds: sql`array(select x from unnest(${projects.factIds}) as x where not (x = any(${ids})))`,
      updatedAt: sql`now()`,
    })
    .where(and(eq(projects.userId, userId), sql`${projects.factIds} && ${ids}`));
}

export interface ManualFact {
  itemId: string | null;
  text: string;
  textHash: string;
  metric: { value: number; unit: string } | null;
  tools: string[];
  /** T-741 D11: set only when the screen was unsure and the person said it is about their work. */
  aboutWorkHash?: string | null;
}

/**
 * A fact the user typed (`origin = 'user'`, no span). It is the user's own claim, so it starts
 * verified. `itemId` must be one of the caller's items, checked here, because the FK ignores RLS.
 */
export async function createManualFact(tx: Tx, userId: string, f: ManualFact): Promise<string> {
  if (f.itemId !== null && (await getItem(tx, userId, f.itemId)) === null)
    throw new InvalidReferenceError('experience item');
  const [row] = await tx
    .insert(experienceFacts)
    .values({
      userId,
      experienceItemId: f.itemId,
      text: f.text,
      textHash: f.textHash,
      aboutWorkHash: f.aboutWorkHash ?? null,
      metricValue: f.metric?.value ?? null,
      metricUnit: f.metric?.unit ?? null,
      tools: f.tools,
      origin: 'user',
      userVerifiedAt: sql`now()`,
    })
    .returning({ id: experienceFacts.id });
  return (row as { id: string }).id;
}

export interface ItemFields {
  kind?: ItemKind;
  employer?: string | null;
  title?: string;
  location?: string | null;
  employmentType?: string | null;
  start?: { date: string; precision: Precision } | null;
  end?: { date: string; precision: Precision } | null;
  isCurrent?: boolean;
  /** T-741 D11: the mark for title and employer together; null clears it, undefined leaves it. */
  aboutWorkHash?: string | null;
}

function itemSet(f: ItemFields) {
  return {
    ...(f.kind !== undefined ? { kind: f.kind } : {}),
    ...(f.employer !== undefined ? { employer: f.employer } : {}),
    ...(f.title !== undefined ? { title: f.title } : {}),
    ...(f.location !== undefined ? { location: f.location } : {}),
    ...(f.employmentType !== undefined ? { employmentType: f.employmentType } : {}),
    ...(f.start !== undefined
      ? { startDate: f.start?.date ?? null, startPrecision: f.start?.precision ?? null }
      : {}),
    ...(f.end !== undefined
      ? { endDate: f.end?.date ?? null, endPrecision: f.end?.precision ?? null }
      : {}),
    ...(f.isCurrent !== undefined ? { isCurrent: f.isCurrent } : {}),
    ...(f.aboutWorkHash !== undefined ? { aboutWorkHash: f.aboutWorkHash } : {}),
  };
}

export async function createManualItem(
  tx: Tx,
  userId: string,
  f: ItemFields & { title: string },
  matchKey: string,
): Promise<string> {
  const [row] = await tx
    .insert(experienceItems)
    .values({ userId, origin: 'user', matchKey, ...itemSet(f), title: f.title })
    .returning({ id: experienceItems.id });
  return (row as { id: string }).id;
}

/**
 * Applies a user's edit to an item. The item becomes `origin = 'user'`, so a later import only
 * fills its empty fields and never moves its header (section 8).
 */
export async function updateItem(
  tx: Tx,
  userId: string,
  itemId: string,
  f: ItemFields,
  matchKey: (employer: string | null, title: string) => string,
): Promise<boolean> {
  const current = await getItem(tx, userId, itemId);
  if (!current) return false;
  const employer = f.employer !== undefined ? f.employer : current.employer;
  const title = f.title ?? current.title;
  await tx
    .update(experienceItems)
    .set({
      ...itemSet(f),
      origin: 'user',
      matchKey: matchKey(employer, title),
      updatedAt: sql`now()`,
    })
    .where(and(eq(experienceItems.id, itemId), eq(experienceItems.userId, userId)));
  return true;
}

/** Deletes the item; its facts go with it (FK cascade). */
export async function deleteItem(tx: Tx, userId: string, itemId: string): Promise<boolean> {
  const facts = await tx
    .select({ id: experienceFacts.id })
    .from(experienceFacts)
    .where(and(eq(experienceFacts.experienceItemId, itemId), eq(experienceFacts.userId, userId)));
  const rows = await tx
    .delete(experienceItems)
    .where(and(eq(experienceItems.id, itemId), eq(experienceItems.userId, userId)))
    .returning({ id: experienceItems.id });
  if (rows.length === 0) return false;
  await dropFromProjects(
    tx,
    userId,
    facts.map((f) => f.id),
  );
  return true;
}
