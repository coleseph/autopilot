/**
 * Extension fill sessions, outcomes and saved jobs (T-408 §6, docs/design/T-408.md).
 *
 * - The application is never chosen by the client: the page URL is resolved to a posting
 *   (ATS, board, job id) and then to the caller's own application under RLS.
 * - Fill only in `awaiting_review` (One-tap, approved in T-412) or `manual_prep`.
 * - S3 answers are decrypted only for fields mapped exactly (vendor name or reviewed mapping),
 *   each decrypt audited as `answers.s3_fill_read` in the transaction that reads it, and the plan
 *   is validated with FillPlanSchema before it leaves. The response is no-store (security plugin).
 * - KMS and the vendor schema read are I/O, so they happen outside any transaction (T-102).
 */
import {
  buildFillPlan,
  FillPlanSchema,
  fillContextFromAnswers,
  FormSchemaSchema,
  isFixtureHost,
  toFillPlan,
  type AtsMatch,
  type CachedMapping,
  type FileHandle,
  type FillPlan,
  type FormSchema,
  type RefValue,
} from '@autopilot/ats-core';
import { AppError, MAX_EXTENSION_FILE_BYTES, type ApplicationState } from '@autopilot/contracts';
import { InvalidTransitionError } from '@autopilot/core';
import type { UserKey } from '@autopilot/crypto';
import {
  applyTransition,
  ApplicationNotFoundError,
  createSnapshot,
  decryptField,
  findApplicationForPosting,
  listArtifacts,
  loadFileRows,
  loadReadyAnswers,
  loadRefRows,
  lookupFieldMappings,
  saveLink,
  type ReadyAnswer,
  type RefRow,
  type Tx,
} from '@autopilot/db';
import { applications, jobs } from '@autopilot/db';
import { writeAudit } from '@autopilot/observability';
import { and, eq } from 'drizzle-orm';
import type { UserTx } from '../deps';
import type {
  ExtensionService,
  ExtensionServiceOptions,
  FillSessionResult,
  ResumeFileResult,
} from './types';

const db = (tx: UserTx): Tx => tx as Tx;
const FILLABLE: readonly string[] = ['awaiting_review', 'manual_prep'];
/** Presign lifetime for a resume the extension fetches immediately (watchdog, #189). */
export const EXTENSION_FILE_TTL_SECONDS = 90;

/** Drops the fragment and checks the URL shape; the contract has already bounded it. */
export function normalizePageUrl(raw: string): URL {
  const u = new URL(raw);
  u.hash = '';
  return u;
}

function mappingMap(rows: Awaited<ReturnType<typeof lookupFieldMappings>>) {
  const out = new Map<string, CachedMapping>();
  for (const r of rows) {
    const prev = out.get(r.signature);
    // A reviewed row wins; otherwise keep the first (oldest).
    if (prev === undefined || (!prev.reviewed && r.reviewed)) out.set(r.signature, r);
  }
  return out;
}

/** Refs of answers whose field mapping is exact: the only refs an S3 value may come from. */
function exactRefs(
  schema: FormSchema,
  answers: readonly ReadyAnswer[],
  mappings: Map<string, CachedMapping>,
) {
  const ctx = fillContextFromAnswers(schema, answers, {
    mappings,
    refs: new Map(),
    files: new Map(),
  });
  const out = new Set<string>();
  for (const a of ctx.answers.values()) {
    if (a.exact && a.prepared.kind === 'ref') out.add(a.prepared.ref);
  }
  return out;
}

async function decryptRefs(
  tx: Tx,
  userId: string,
  key: UserKey,
  rows: readonly RefRow[],
  allowedS3: ReadonlySet<string>,
): Promise<Map<string, RefValue>> {
  const refs = new Map<string, RefValue>();
  for (const r of rows) {
    if (r.enc !== null) {
      if (r.sensitivity !== 'S3' || !allowedS3.has(r.ref)) continue;
      // Audited in the transaction that reads it; a failed audit write aborts the plan.
      await writeAudit(tx, {
        userId,
        actor: `user:${userId}`,
        action: 'answers.s3_fill_read',
        target: { type: 'answer', id: r.enc.rowId },
      });
      const value = decryptField<string | string[]>(
        key,
        { userId, table: 'answers', column: 'enc_value', rowId: r.enc.rowId },
        r.enc.ciphertext,
      );
      refs.set(r.ref, { value, sensitivity: 'S3', intent: r.intentKey });
    } else if (r.value !== null && r.sensitivity !== 'S3') {
      refs.set(r.ref, { value: r.value, sensitivity: r.sensitivity, intent: r.intentKey });
    }
  }
  return refs;
}

/** Everything the plan reads, in one RLS transaction: answers, mappings, refs (S3 audited), files. */
async function planInTx(
  tx: Tx,
  userId: string,
  applicationId: string,
  formSchema: FormSchema,
  key: UserKey,
): Promise<FillPlan> {
  const answers = await loadReadyAnswers(tx, applicationId);
  const mappings = mappingMap(
    await lookupFieldMappings(
      tx,
      formSchema.fields.map((f) => f.signature),
    ),
  );
  const refList = answers.flatMap((a) => (a.answerRef === null ? [] : [a.answerRef]));
  const rows = await loadRefRows(tx, userId, refList);
  const fileRows = await loadFileRows(tx, userId, refList);
  const refs = await decryptRefs(tx, userId, key, rows, exactRefs(formSchema, answers, mappings));
  const files = new Map<string, FileHandle>(
    fileRows.map((f) => [
      f.ref,
      { fileId: f.fileId, name: f.name, mimeType: f.mimeType, size: f.size },
    ]),
  );
  const ctx = fillContextFromAnswers(formSchema, answers, { mappings, refs, files });
  return buildFillPlan(formSchema, ctx);
}

/** Snapshot of what was sent, then mark_submitted_manually by the user (reason extension_observed). */
async function recordObservedSubmit(
  tx: Tx,
  userId: string,
  applicationId: string,
  formSchemaId: string | null,
  key: UserKey,
): Promise<{ state: ApplicationState; changed: boolean }> {
  const answers = await loadReadyAnswers(tx, applicationId);
  const arts = await listArtifacts(tx, applicationId);
  const latest = (kind: 'resume' | 'cover_letter') =>
    arts.filter((a) => a.kind === kind).at(-1)?.id ?? null;
  await createSnapshot(tx, {
    userId,
    applicationId,
    resumeArtifactId: latest('resume'),
    coverArtifactId: latest('cover_letter'),
    formSchemaId,
    answers: answers.map((a) => ({
      fieldSignature: a.fieldSignature,
      intentKey: a.intentKey,
      value: a.value,
      answerRef: a.answerRef,
      factIds: a.factIds,
      sensitive: false,
    })),
    submittedAt: new Date(),
    key,
  });
  try {
    const res = await applyTransition(tx, {
      applicationId,
      event: 'mark_submitted_manually',
      actor: `user:${userId}`,
      reason: 'extension_observed',
      trace: { traceId: null },
    });
    await writeAudit(tx, {
      userId,
      actor: `user:${userId}`,
      action: 'application.submit.observed',
      target: { type: 'application', id: applicationId },
    });
    return { state: res.to, changed: true };
  } catch (err) {
    if (err instanceof ApplicationNotFoundError) throw new AppError('not_found', 'Not found');
    throw err;
  }
}

/** The stored schema, else (when HTTP is configured) the vendor's live one; 409 when neither. */
async function resolveSchema(
  opts: ExtensionServiceOptions,
  posting: AtsMatch,
  storedJson: unknown,
): Promise<FormSchema> {
  const stored = FormSchemaSchema.safeParse(storedJson);
  if (stored.success && stored.data.ats === posting.ats) return stored.data;
  if (opts.http !== undefined) {
    const adapter = opts.adapters.find((a) => a.ats === posting.ats);
    const live = (await adapter?.fetchSchema(posting, opts.http)) ?? null;
    if (live !== null) return live;
  }
  throw new AppError('conflict', 'Form not available', [{ path: 'schema', code: 'missing' }]);
}

export function createExtensionService(opts: ExtensionServiceOptions): ExtensionService {
  const match = (raw: string): AtsMatch => {
    const url = normalizePageUrl(raw);
    if (isFixtureHost(url) && !opts.allowFixtureHosts) throw new AppError('not_found', 'Not found');
    for (const a of opts.adapters) {
      const m = a.detect(url);
      if (m !== null) return m;
    }
    throw new AppError('not_found', 'Not found');
  };

  return {
    async fillSession(userId, url): Promise<FillSessionResult> {
      const posting = match(url);
      const found = await opts.db.withUserTx(userId, (t) =>
        findApplicationForPosting(db(t), userId, posting),
      );
      if (found === null) throw new AppError('not_found', 'No application for this page');
      if (!FILLABLE.includes(found.state)) {
        throw new AppError('conflict', 'Application is not ready to fill', [
          { path: 'state', code: found.state },
        ]);
      }
      const formSchema = await resolveSchema(opts, posting, found.schema);
      const key = await opts.keys.get(userId);
      const plan = await opts.db.withUserTx(userId, (t) =>
        planInTx(db(t), userId, found.id, formSchema, key),
      );
      return {
        applicationId: found.id,
        ats: posting.ats,
        lane: found.lane as FillSessionResult['lane'],
        state: found.state as ApplicationState,
        plan: toFillPlan(FillPlanSchema.parse(plan)),
      };
    },

    async ownsApplication(tx, userId, applicationId) {
      const [row] = await db(tx)
        .select({ id: applications.id })
        .from(applications)
        .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)))
        .limit(1);
      return row !== undefined;
    },

    async outcome(userId, applicationId, input) {
      const key = input.outcome === 'submitted' ? await opts.keys.get(userId) : null;
      return opts.db.withUserTx(userId, async (t) => {
        const tx = db(t);
        const [row] = await tx
          .select({ state: applications.state, formSchemaId: jobs.formSchemaId })
          .from(applications)
          .leftJoin(jobs, eq(jobs.id, applications.jobId))
          .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)));
        if (row === undefined) throw new AppError('not_found', 'Not found');
        if (input.outcome !== 'submitted' || key === null) {
          // Only the submit changes state; the other outcomes are signals for the panel (T-408 §6).
          return { state: row.state as ApplicationState, changed: false };
        }
        if (row.state === 'submitted')
          return { state: row.state as ApplicationState, changed: false };
        if (!FILLABLE.includes(row.state)) {
          throw new AppError('conflict', 'Application cannot be marked submitted', [
            { path: 'state', code: row.state },
          ]);
        }
        return recordObservedSubmit(tx, userId, applicationId, row.formSchemaId, key);
      });
    },

    async undoObservedSubmit(t, userId, applicationId) {
      const tx = db(t);
      try {
        const res = await applyTransition(tx, {
          applicationId,
          event: 'undo_observed_submit',
          actor: `user:${userId}`,
          reason: 'user_action',
          trace: { traceId: null },
        });
        await writeAudit(tx, {
          userId,
          actor: `user:${userId}`,
          action: 'application.submit.undo',
          target: { type: 'application', id: applicationId },
        });
        return { state: res.to };
      } catch (err) {
        if (err instanceof InvalidTransitionError) {
          throw new AppError('conflict', 'This submit can no longer be undone', [
            { path: 'state', code: err.code },
          ]);
        }
        if (err instanceof ApplicationNotFoundError) throw new AppError('not_found', 'Not found');
        throw err;
      }
    },

    async resumeFile(userId, applicationId, fileId): Promise<ResumeFileResult> {
      const files = opts.files;
      if (files === undefined) {
        throw new AppError('conflict', 'File transfer unavailable', [
          { path: 'file', code: 'unavailable' },
        ]);
      }
      const ref = `file:${fileId}`;
      const file = await opts.db.withUserTx(userId, async (t) => {
        const tx = db(t);
        const [row] = await tx
          .select({ state: applications.state })
          .from(applications)
          .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)));
        if (row === undefined) throw new AppError('not_found', 'Not found');
        if (!FILLABLE.includes(row.state)) {
          throw new AppError('conflict', 'Application is not ready to fill', [
            { path: 'state', code: row.state },
          ]);
        }
        // Only a file this application's ready answers attach; any other id of the user is 404.
        const answers = await loadReadyAnswers(tx, applicationId);
        if (!answers.some((a) => a.answerRef === ref)) return null;
        const [f] = await loadFileRows(tx, userId, [ref]);
        if (f === undefined) return null;
        if (f.size > MAX_EXTENSION_FILE_BYTES) {
          throw new AppError('conflict', 'File is too large', [
            { path: 'file', code: 'too_large' },
          ]);
        }
        // Every resume read by the extension is traceable; a failed audit write refuses the read.
        await writeAudit(tx, {
          userId,
          actor: `user:${userId}`,
          action: 'extension.file_read',
          target: { type: 'file', id: f.fileId },
        });
        return f;
      });
      if (file === null) throw new AppError('not_found', 'Not found');
      // The extension fetches at once, so the link lives only briefly.
      const signed = await files.downloadUrl(userId, file.fileId, {
        ttlSeconds: EXTENSION_FILE_TTL_SECONDS,
      });
      return {
        url: signed.url,
        expiresInSeconds: signed.expiresInSeconds,
        name: file.name,
        mimeType: file.mimeType,
        size: file.size,
      };
    },

    saveJob: (tx, userId, url, title) => {
      const u = normalizePageUrl(url);
      return saveLink(db(tx), userId, u.href, title.trim().slice(0, 300));
    },
  };
}
