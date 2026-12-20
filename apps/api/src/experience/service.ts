import { createHash } from 'node:crypto';
import {
  AppError,
  ResumeImportStats,
  type ExperienceFact,
  type ExperienceItem,
  type ResumeImport,
} from '@autopilot/contracts';
import { experienceMatchKey, normalizeFactText } from '@autopilot/core';
import {
  createManualFact,
  createManualItem,
  createResumeImport,
  decryptField,
  deleteFact,
  deleteItem,
  encryptField,
  enqueueOutbox,
  FileNotReadyError,
  getFact,
  getItem,
  getResumeImport,
  InvalidReferenceError,
  latestImportId,
  loadBankView,
  loadFactSource,
  promoteImportText,
  resumeTextRef,
  updateFact,
  updateItem,
  type BankViewFact,
  type BankViewItem,
  type ItemFields,
  type ResumeImportRow,
  type Tx,
} from '@autopilot/db';
import { writeAudit, type Logger } from '@autopilot/observability';
import type { UserKey } from '@autopilot/crypto';
import type { Database, UserTx } from '../deps';
import type { ExperienceService, ImportKeyOpener, ItemPatchIn, KeyProvider } from './types';

const db = (tx: UserTx): Tx => tx as Tx;

/** Outbox key per import, so a retried create never starts a second workflow. */
export const importOutboxKey = (importId: string): string => `resume_import:${importId}`;

/** Characters of context shown either side of a fact's span (design section 3.2). */
export const SOURCE_CONTEXT = 200;

const factHash = (text: string): string =>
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

/** An end before the start, or an end on a current role, is refused rather than stored. */
function checkDates(f: ItemFields, current?: BankViewItem): void {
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
  /** Used only by `factSource`, which reads the data key before opening its transaction. */
  readonly db: Database;
  readonly keys: KeyProvider;
  /**
   * Opens staged import text so `factSource` can move it to the user's DEK. Without it, staged
   * text is not shown (it is purged 24 hours after staging).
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

  /**
   * The worker staged the import's text under a per-import key (it cannot use the user's DEK). The
   * first time the user opens it, the text moves to the user's DEK: KMS is called before the write
   * transaction (T-102), and the write applies only if the row still holds the key that was opened.
   */
  async function promoteStagedSource(userId: string, factId: string, key: UserKey) {
    const staged = await opts.db.withUserTx(userId, (txh) =>
      loadFactSource(db(txh), userId, factId),
    );
    if (staged?.wrappedKey == null || opts.importKeys === undefined) return;
    const ref = resumeTextRef(userId, staged.importId);
    let text: string;
    try {
      const stagingKey = await opts.importKeys.open(userId, staged.importId, staged.wrappedKey);
      try {
        text = decryptField<string>(stagingKey, ref, staged.enc);
      } finally {
        stagingKey.destroy();
      }
    } catch (err) {
      // KMS refused or the ciphertext did not open: log the error class only, never the text.
      opts.logger?.warn('resume.promote_failed', {
        errorCode: err instanceof Error ? err.name : 'unknown',
      });
      return;
    }
    const wrapped = staged.wrappedKey;
    await opts.db.withUserTx(userId, async (txh) => {
      const tx = db(txh);
      if (await promoteImportText(tx, staged.importId, wrapped, encryptField(key, ref, text)))
        await writeAudit(
          tx,
          {
            userId,
            actor: `user:${userId}`,
            action: 'resume.text_promoted',
            target: { type: 'resume_import', id: staged.importId },
          },
          opts.logger,
        );
    });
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
      const key = await opts.keys.get(userId);
      await promoteStagedSource(userId, factId, key);
      return opts.db.withUserTx(userId, async (txh) => {
        const tx = db(txh);
        const src = await loadFactSource(tx, userId, factId);
        // Still staged here means the promote above could not run (expired or no import key).
        if (!src || src.wrappedKey !== null) throw notFound('source');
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
        const text = decryptField<string>(key, resumeTextRef(userId, src.importId), src.enc);
        if (src.end > text.length) throw notFound('source');
        return {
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
          ? { text: { value: patch.text, hash: factHash(patch.text) } }
          : {}),
        ...(patch.neverUse !== undefined ? { neverUse: patch.neverUse } : {}),
        ...(patch.verified !== undefined ? { verified: patch.verified } : {}),
        ...(patch.isPublic !== undefined ? { isPublic: patch.isPublic } : {}),
      });
      const row = ok ? await getFact(t, userId, factId) : null;
      if (!row) throw notFound('fact');
      return factView(row, await latestImportId(t, userId));
    },

    async deleteFact(tx, userId, factId) {
      if (!(await deleteFact(db(tx), userId, factId))) throw notFound('fact');
    },

    async createFact(tx, userId, fact) {
      const t = db(tx);
      try {
        const id = await createManualFact(t, userId, {
          itemId: fact.itemId,
          text: fact.text,
          textHash: factHash(fact.text),
          metric: fact.metric ?? null,
          tools: fact.tools ?? [],
        });
        const row = await getFact(t, userId, id);
        if (!row) throw new AppError('internal', 'fact vanished after insert');
        return factView(row, null);
      } catch (e) {
        if (e instanceof InvalidReferenceError)
          throw bad('itemId', 'invalid_reference', 'Unknown experience item');
        throw e;
      }
    },

    async createItem(tx, userId, body) {
      const t = db(tx);
      const fields = { ...itemFields(body), title: body.title };
      checkDates(fields);
      const id = await createManualItem(
        t,
        userId,
        fields,
        experienceMatchKey(body.employer ?? null, body.title),
      );
      const item = await getItem(t, userId, id);
      if (!item) throw new AppError('internal', 'item vanished after insert');
      return itemView(item, []);
    },

    async updateItem(tx, userId, itemId, patch) {
      const t = db(tx);
      const current = await getItem(t, userId, itemId);
      if (!current) throw notFound('item');
      const fields = itemFields(patch);
      checkDates(fields, current);
      await updateItem(t, userId, itemId, fields, experienceMatchKey);
      const item = await getItem(t, userId, itemId);
      if (!item) throw notFound('item');
      return itemWithFacts(t, userId, item);
    },

    async deleteItem(tx, userId, itemId) {
      if (!(await deleteItem(db(tx), userId, itemId))) throw notFound('item');
    },
  };
}
