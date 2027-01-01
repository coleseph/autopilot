import { createHash } from 'node:crypto';
import {
  AppError,
  ResumeImportStats,
  type ExperienceFact,
  type ExperienceItem,
  type ResumeImport,
} from '@autopilot/contracts';
import {
  ABOUT_WORK_QUESTION,
  aboutWorkMark,
  cleanWords,
  experienceMatchKey,
  gateSavedTexts,
  normalizeFactText,
} from '@autopilot/core';
import {
  createManualFact,
  createManualItem,
  createResumeImport,
  decryptField,
  deleteFact,
  deleteItem,
  enqueueOutbox,
  FileNotReadyError,
  getFact,
  getItem,
  getResumeImport,
  InvalidReferenceError,
  latestImportId,
  loadBankView,
  loadFactSource,
  resumeTextRef,
  updateFact,
  updateItem,
  type BankViewFact,
  type BankViewItem,
  type ItemFields,
  type ResumeImportRow,
  type Tx,
  requestMatchRefresh,
} from '@autopilot/db';
import { currentOrigin, writeAudit, type Logger } from '@autopilot/observability';
import type { Database, UserTx } from '../deps';
import type { ExperienceService, ImportKeyOpener, ItemPatchIn } from './types';

const db = (tx: UserTx): Tx => tx as Tx;

/**
 * T-741 D11: the screen on every text the person saves. Returns the mark to store (null unless an
 * unsure text was confirmed to be about work). `cut` and `unsure` throw one fixed answer each that
 * names no category, and nothing about them is logged or counted.
 */
export function screenedMark(
  texts: readonly (string | null | undefined)[],
  aboutWork: boolean | undefined,
  path: 'text' | 'title',
): string | null {
  const gate = gateSavedTexts(
    texts.filter((t): t is string => typeof t === 'string'),
    aboutWork === true,
  );
  if (gate.result === 'cut')
    throw new AppError('invalid_request', 'Part of this text cannot be saved as written', [
      { path, code: 'screen_cut' },
    ]);
  if (gate.result === 'ask')
    throw new AppError('invalid_request', ABOUT_WORK_QUESTION, [{ path, code: 'screen_unsure' }]);
  return gate.mark ? aboutWorkMark(texts) : null;
}

/** Outbox key per import, so a retried create never starts a second workflow. */
export const importOutboxKey = (importId: string): string => `resume_import:${importId}`;

/** Characters of context shown either side of a fact's span (design section 3.2). */
export const SOURCE_CONTEXT = 200;

export const factHash = (text: string): string =>
  createHash('sha256').update(normalizeFactText(text)).digest('hex');

function importView(row: ResumeImportRow): ResumeImport {
  const stats = row.stats === null ? null : ResumeImportStats.safeParse(row.stats);
  return {
    id: row.id,
    fileId: row.fileId,
    status: row.status,
    errorCode: row.errorCode,
    nameCheck: row.nameCheck,
    stats: stats?.success === true ? stats.data : null,
    createdAt: row.createdAt.toISOString(),
  };
}

function factView(f: BankViewFact, latest: string | null): ExperienceFact {
  return {
    id: f.id,
    itemId: f.itemId,
    text: f.text,
    metric:
      f.metricValue === null || f.metricUnit === null
        ? null
        : { value: f.metricValue, unit: f.metricUnit },
    tools: f.tools,
    origin: f.origin,
    verified: f.verifiedAt !== null,
    neverUse: f.neverUse,
    isPublic: f.isPublic,
    isNew: latest !== null && f.sourceImportId === latest && f.verifiedAt === null,
    userEdited: f.userEditedAt !== null,
    hasSource: f.hasSpan && f.sourceImportId !== null,
  };
}

function itemView(i: BankViewItem, facts: ExperienceFact[]): ExperienceItem {
  return {
    id: i.id,
    kind: i.kind,
    origin: i.origin,
    employer: i.employer,
    title: i.title,
    location: i.location,
    employmentType: i.employmentType,
    start:
      i.startDate === null ? null : { date: i.startDate, precision: i.startPrecision ?? 'year' },
    end: i.endDate === null ? null : { date: i.endDate, precision: i.endPrecision ?? 'year' },
    isCurrent: i.isCurrent,
    facts,
  };
}

const bad = (path: string, code: string, message: string) =>
  new AppError('invalid_request', message, [{ path, code }]);
const notFound = (what: string) => new AppError('not_found', `${what} not found`);
const unavailableSource = () => new AppError('unavailable', 'source text is unavailable');

/** An end before the start, or an end on a current role, is refused rather than stored. */
export function checkDates(f: ItemFields, current?: BankViewItem): void {
  const start = f.start !== undefined ? f.start?.date : current?.startDate;
  const end = f.end !== undefined ? f.end?.date : current?.endDate;
  const isCurrent = f.isCurrent ?? current?.isCurrent ?? false;
  if (start != null && end != null && end < start)
    throw bad('end', 'end_before_start', 'The end date is before the start date');
  if (isCurrent && end != null)
    throw bad('end', 'current_with_end', 'A current role has no end date');
}

function itemFields(b: ItemPatchIn): ItemFields {
  return {
    ...(b.kind !== undefined ? { kind: b.kind } : {}),
    ...(b.title !== undefined ? { title: b.title } : {}),
    ...(b.employer !== undefined ? { employer: b.employer } : {}),
    ...(b.location !== undefined ? { location: b.location } : {}),
    ...(b.employmentType !== undefined ? { employmentType: b.employmentType } : {}),
    ...(b.start !== undefined ? { start: b.start } : {}),
    ...(b.end !== undefined ? { end: b.end } : {}),
    ...(b.isCurrent !== undefined ? { isCurrent: b.isCurrent } : {}),
  };
}

export interface ExperienceServiceOptions {
  /** Used only by `factSource`, which opens the staging key before its transactions. */
  readonly db: Database;
  /**
   * Opens staged import text so `factSource` can show it read-only during the 24-hour review
   * (ADR-0026 amendment). Without it, staged text is unavailable.
   */
  readonly importKeys?: ImportKeyOpener;
  readonly logger?: Logger;
}

/**
 * Resume import and experience bank API (docs/design/T-203.md section 3.2). Client-supplied
 * references (a file id, a manual fact's item id) are checked under the caller's RLS transaction;
 * another user's row, an unknown id and the wrong kind of row all get the same answer, so nothing
 * about other users leaks.
 */
export function createExperienceService(opts: ExperienceServiceOptions): ExperienceService {
  async function itemWithFacts(tx: Tx, userId: string, item: BankViewItem) {
    const bank = await loadBankView(tx, userId);
    const facts = bank.facts
      .filter((f) => f.itemId === item.id)
      .map((f) => factView(f, bank.latestImportId));
    return itemView(item, facts);
  }

  return {
    async ownsImport(tx, userId, importId) {
      const row = await getResumeImport(db(tx), importId);
      return row?.userId === userId;
    },

    async createImport(tx, userId, fileId) {
      try {
        const { row, created } = await createResumeImport(db(tx), userId, fileId);
        if (created) {
          await enqueueOutbox(db(tx), {
            userId,
            topic: 'workflow.resume_import',
            payload: { importId: row.id, userId },
            trace: currentOrigin(),
            idempotencyKey: importOutboxKey(row.id),
          });
        }
        return importView(row);
      } catch (e) {
        if (e instanceof InvalidReferenceError) throw notFound('file');
        if (e instanceof FileNotReadyError)
          throw new AppError('conflict', 'file is not ready', [
            { path: 'fileId', code: 'file_not_ready' },
          ]);
        throw e;
      }
    },

    async getImport(tx, userId, importId) {
      const row = await getResumeImport(db(tx), importId);
      if (row?.userId !== userId) throw notFound('import');
      return importView(row);
    },

    async ownsFact(tx, userId, factId) {
      return (await getFact(db(tx), userId, factId)) !== null;
    },

    async ownsItem(tx, userId, itemId) {
      return (await getItem(db(tx), userId, itemId)) !== null;
    },

    async bank(tx, userId) {
      const b = await loadBankView(db(tx), userId);
      const facts = b.facts.map((f) => factView(f, b.latestImportId));
      return {
        items: b.items.map((i) =>
          itemView(
            i,
            facts.filter((f) => f.itemId === i.id),
          ),
        ),
        otherFacts: facts.filter((f) => f.itemId === null),
        projects: b.projects,
        skills: b.skills,
        latestImportId: b.latestImportId,
      };
    },

    async factSource(userId, factId) {
      // KMS is called between two short transactions, never inside one (T-102).
      const src = await opts.db.withUserTx(userId, (txh) =>
        loadFactSource(db(txh), userId, factId),
      );
      if (!src) throw notFound('source');
      if (src.kind === 'expired') return { status: 'expired', importId: src.importId };
      if (opts.importKeys === undefined) throw unavailableSource();
      const ref = resumeTextRef(userId, src.importId);
      let text: string;
      try {
        const stagingKey = await opts.importKeys.open(userId, src.importId, src.wrappedKey);
        try {
          text = decryptField<string>(stagingKey, ref, src.enc);
        } finally {
          stagingKey.destroy();
        }
      } catch (err) {
        // KMS refused or the ciphertext did not open: log the error class only, never the text.
        opts.logger?.warn('resume.source_open_failed', {
          errorCode: err instanceof Error ? err.name : 'unknown',
        });
        throw unavailableSource();
      }
      return opts.db.withUserTx(userId, async (txh) => {
        const tx = db(txh);
        // A purge between the two reads wins: show nothing once the staged text is gone.
        const still = await loadFactSource(tx, userId, factId);
        if (
          still?.kind !== 'staged' ||
          !Buffer.from(still.wrappedKey).equals(Buffer.from(src.wrappedKey))
        )
          return { status: 'expired', importId: src.importId };
        if (src.end > text.length) throw notFound('source');
        // Audited in the same transaction as the read; a failed audit write aborts it.
        await writeAudit(
          tx,
          {
            userId,
            actor: `user:${userId}`,
            action: 'resume.source_view',
            target: { type: 'resume_import', id: src.importId },
          },
          opts.logger,
        );
        return {
          status: 'available',
          importId: src.importId,
          before: text.slice(Math.max(0, src.start - SOURCE_CONTEXT), src.start),
          quote: text.slice(src.start, src.end),
          after: text.slice(src.end, src.end + SOURCE_CONTEXT),
        };
      });
    },

    async updateFact(tx, userId, factId, patch) {
      const t = db(tx);
      const ok = await updateFact(t, userId, factId, {
        ...(patch.text !== undefined
          ? {
              text: {
                value: patch.text,
                hash: factHash(patch.text),
                aboutWorkHash: screenedMark([patch.text], patch.aboutWork, 'text'),
              },
            }
          : {}),
        ...(patch.neverUse !== undefined ? { neverUse: patch.neverUse } : {}),
        ...(patch.verified !== undefined ? { verified: patch.verified } : {}),
        ...(patch.isPublic !== undefined ? { isPublic: patch.isPublic } : {}),
      });
      const row = ok ? await getFact(t, userId, factId) : null;
      if (!row) throw notFound('fact');
      // T-705 D1: the experience bank feeds every profile's match (skills, tools, years).
      await requestMatchRefresh(t, userId, 'all');
      return factView(row, await latestImportId(t, userId));
    },

    async deleteFact(tx, userId, factId) {
      if (!(await deleteFact(db(tx), userId, factId))) throw notFound('fact');
      await requestMatchRefresh(db(tx), userId, 'all');
    },

    async createFact(tx, userId, fact) {
      const t = db(tx);
      const aboutWorkHash = screenedMark([fact.text], fact.aboutWork, 'text');
      // A tool or a unit is a word, not a story: there is no question to ask, so the screen must
      // call each clean. Nothing says which one failed or why (T-741 D11 review).
      const words = [...(fact.tools ?? []), ...(fact.metric ? [fact.metric.unit] : [])];
      if (cleanWords(words).length !== words.length)
        throw new AppError('invalid_request', 'Part of this text cannot be saved as written', [
          { path: 'tools', code: 'screen_cut' },
        ]);
      try {
        const id = await createManualFact(t, userId, {
          itemId: fact.itemId,
          text: fact.text,
          textHash: factHash(fact.text),
          aboutWorkHash,
          metric: fact.metric ?? null,
          tools: fact.tools ?? [],
        });
        const row = await getFact(t, userId, id);
        if (!row) throw new AppError('internal', 'fact vanished after insert');
        await requestMatchRefresh(t, userId, 'all');
        return factView(row, null);
      } catch (e) {
        if (e instanceof InvalidReferenceError)
          throw bad('itemId', 'invalid_reference', 'Unknown experience item');
        throw e;
      }
    },

    async createItem(tx, userId, body) {
      const t = db(tx);
      const aboutWorkHash = screenedMark([body.title, body.employer], body.aboutWork, 'title');
      const fields = { ...itemFields(body), title: body.title, aboutWorkHash };
      checkDates(fields);
      const id = await createManualItem(
        t,
        userId,
        fields,
        experienceMatchKey(body.employer ?? null, body.title),
      );
      const item = await getItem(t, userId, id);
      if (!item) throw new AppError('internal', 'item vanished after insert');
      await requestMatchRefresh(t, userId, 'all');
      return itemView(item, []);
    },

    async updateItem(tx, userId, itemId, patch) {
      const t = db(tx);
      const current = await getItem(t, userId, itemId);
      if (!current) throw notFound('item');
      const fields = itemFields(patch);
      if (patch.title !== undefined || patch.employer !== undefined)
        fields.aboutWorkHash = screenedMark(
          [
            patch.title ?? current.title,
            patch.employer !== undefined ? patch.employer : current.employer,
          ],
          patch.aboutWork,
          'title',
        );
      checkDates(fields, current);
      await updateItem(t, userId, itemId, fields, experienceMatchKey);
      const item = await getItem(t, userId, itemId);
      if (!item) throw notFound('item');
      await requestMatchRefresh(t, userId, 'all');
      return itemWithFacts(t, userId, item);
    },

    async deleteItem(tx, userId, itemId) {
      if (!(await deleteItem(db(tx), userId, itemId))) throw notFound('item');
      await requestMatchRefresh(db(tx), userId, 'all');
    },
  };
}
