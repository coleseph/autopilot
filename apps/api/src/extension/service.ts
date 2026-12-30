/**
 * Extension fill sessions, outcomes and saved jobs (T-408 §6, docs/design/T-408.md).
 *
 * - The application is never chosen by the client: the page URL is resolved to a posting
 *   (ATS, board, job id) and then to the caller's own application under RLS.
 * - Fill only in `approved` (One-tap, the user approved it, T-708) or `manual_prep`. An approval
 *   whose inputs changed since (answers, self-ID, overrides, resume, draft) is revised back to
 *   review and refused, so the extension never fills what the user did not approve.
 * - S3 answers are decrypted only for fields mapped exactly (vendor name or reviewed mapping),
 *   each decrypt audited as `answers.s3_fill_read` in the transaction that reads it, and the plan
 *   is validated with FillPlanSchema before it leaves. The response is no-store (security plugin).
 * - KMS and the vendor schema read are I/O, so they happen outside any transaction (T-102).
 */
import {
  FillPlanSchema,
  FormSchemaSchema,
  isFixtureHost,
  toFillPlan,
  type AtsMatch,
  type FileHandle,
  type FormSchema,
} from '@autopilot/ats-core';
import { AppError, MAX_EXTENSION_FILE_BYTES, type ApplicationState } from '@autopilot/contracts';
import { InvalidTransitionError, REVIEW_STATES } from '@autopilot/core';
import type { UserKey } from '@autopilot/crypto';
import {
  applyTransition,
  approvalIsCurrent,
  ApplicationNotFoundError,
  findApplicationForPosting,
  findResumeArtifactFile,
  loadFileRows,
  loadReadyAnswers,
  reviseIfApproved,
  roleSentElsewhere,
  saveLink,
  type Tx,
  usableFormSchemaId,
} from '@autopilot/db';
import { applications } from '@autopilot/db';
import { currentOrigin, writeAudit } from '@autopilot/observability';
import { and, eq } from 'drizzle-orm';
import type { UserTx } from '../deps';
import { assertPostingNotFlagged } from '../applications/posting-flagged';
import { planInTx } from '../fill/plan';
import { snapshotSubmittedApplication } from '../fill/snapshot';
import type {
  ExtensionService,
  ExtensionServiceOptions,
  FillSessionResult,
  InlineResume,
  ResumeFileResult,
} from './types';

const db = (tx: UserTx): Tx => tx as Tx;
const FILLABLE: readonly string[] = ['approved', 'manual_prep'];
/**
 * An observed submit is a fact about the employer page, not a permission: the user may have filled
 * and sent the form themselves before approving, so the review states all record it (T-708).
 */
const OBSERVABLE: readonly string[] = REVIEW_STATES;

/**
 * The 409 the extension shows. For `awaiting_review` it also names the user's own application, so
 * the side panel can link to its review page (T-708 §11); no other field of it leaves.
 */
const notReady = (state: string, applicationId?: string): AppError =>
  new AppError('conflict', 'Application is not ready to fill', [
    { path: 'state', code: state },
    ...(state === 'awaiting_review' && applicationId !== undefined
      ? [{ path: 'applicationId', code: applicationId }]
      : []),
  ]);

/**
 * Inside the plan transaction: the state is still fillable and an approval still covers every
 * input. Throws the 409 the extension shows; the stale approval itself is revised by `fillSession`.
 */
async function assertFillable(tx: Tx, applicationId: string): Promise<void> {
  const [row] = await tx
    .select({ state: applications.state })
    .from(applications)
    .where(eq(applications.id, applicationId))
    .for('share');
  if (row === undefined) throw new AppError('not_found', 'Not found');
  if (!FILLABLE.includes(row.state)) throw notReady(row.state, applicationId);
  if (row.state === 'approved' && !(await approvalIsCurrent(tx, applicationId)))
    throw notReady('approval_stale');
  // T-952: another copy of this role was already sent; the extension fills nothing for this one.
  if (await roleSentElsewhere(tx, applicationId)) throw notReady('duplicate_applied');
  await assertPostingNotFlagged(tx, applicationId);
}
/** Presign lifetime for a resume the extension fetches immediately (watchdog, #189). */
export const EXTENSION_FILE_TTL_SECONDS = 90;

/** Drops the fragment and checks the URL shape; the contract has already bounded it. */
export function normalizePageUrl(raw: string): URL {
  const u = new URL(raw);
  u.hash = '';
  return u;
}

/** Snapshot of what was sent, then mark_submitted_manually by the user (reason extension_observed). */
async function recordObservedSubmit(
  tx: Tx,
  userId: string,
  applicationId: string,
  formSchemaId: string | null,
  key: UserKey,
): Promise<{ state: ApplicationState; changed: boolean }> {
  await snapshotSubmittedApplication(tx, userId, applicationId, formSchemaId, key);
  try {
    const res = await applyTransition(tx, {
      applicationId,
      event: 'mark_submitted_manually',
      actor: `user:${userId}`,
      reason: 'extension_observed',
      trace: currentOrigin(),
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

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** PDF, unless a file field's accept list rules it out and allows .docx (T-704 §8.1). */
export function resumeFormatFor(schema: FormSchema): 'pdf' | 'docx' {
  const accepts = schema.fields.flatMap((f) =>
    f.family === 'file' && f.accept !== undefined && f.accept.length > 0
      ? [f.accept.map((a) => a.replace(/^\./, '').toLowerCase())]
      : [],
  );
  const docxOnly = accepts.some(
    (a) =>
      !a.includes('pdf') &&
      !a.includes('application/pdf') &&
      (a.includes('docx') || a.includes(DOCX_MIME)),
  );
  return docxOnly ? 'docx' : 'pdf';
}

/**
 * The plan's resume for an approved application (T-704 §8.1): the tailored file when one renders,
 * `null` (no resume attached) when rendering is refused, undefined when there is no tailored resume.
 * Runs outside any transaction: it does KMS and object-store I/O.
 */
async function tailoredResume(
  opts: ExtensionServiceOptions,
  userId: string,
  applicationId: string,
  schema: FormSchema,
): Promise<FileHandle | null | undefined> {
  let r;
  try {
    r = await opts.documents.ensureResume(userId, applicationId, resumeFormatFor(schema));
  } catch (err) {
    if (err instanceof AppError && err.code === 'conflict') return null;
    throw err;
  }
  if (r === null) return undefined;
  return {
    fileId: r.fileId,
    name: r.filename,
    mimeType: r.mimeType,
    size: r.bytes.length,
    delivery: 'inline',
  };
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
    async fillSession(userId, url, embeddedIn): Promise<FillSessionResult> {
      const posting = match(url);
      const found = await opts.db.withUserTx(userId, (t) =>
        findApplicationForPosting(db(t), userId, posting),
      );
      if (found === null) throw new AppError('not_found', 'No application for this page');
      await opts.db.withUserTx(userId, (t) => assertPostingNotFlagged(db(t), found.id));
      if (!FILLABLE.includes(found.state)) throw notReady(found.state, found.id);
      if (found.state === 'approved') {
        const revised = await opts.db.withUserTx(userId, async (t) => {
          if (await approvalIsCurrent(db(t), found.id)) return false;
          return reviseIfApproved(db(t), {
            applicationId: found.id,
            actor: `user:${userId}`,
            reason: 'answers_changed',
            trace: currentOrigin(),
          });
        });
        if (revised) throw notReady('awaiting_review', found.id);
      }
      const formSchema = await resolveSchema(opts, posting, found.schema);
      const resume =
        found.state === 'approved'
          ? await tailoredResume(opts, userId, found.id, formSchema)
          : undefined;
      const key = await opts.keys.get(userId);
      const plan = await opts.db.withUserTx(userId, async (t) => {
        await assertFillable(db(t), found.id);
        const built = await planInTx(
          db(t),
          userId,
          found.id,
          formSchema,
          key,
          resume === undefined ? {} : { resume },
        );
        if (embeddedIn !== undefined) {
          // The embedder's host is display data from the client and is not stored (the audit row
          // carries ids only); the row marks that this fill ran inside another site's page.
          await writeAudit(db(t), {
            userId,
            actor: `user:${userId}`,
            action: 'extension.fill_embedded',
            target: { type: 'application', id: found.id },
          });
        }
        return built;
      });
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
          .select({ state: applications.state, jobId: applications.jobId })
          .from(applications)
          .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)));
        if (row === undefined) throw new AppError('not_found', 'Not found');
        if (input.outcome !== 'submitted' || key === null) {
          // Only the submit changes state; the other outcomes are signals for the panel (T-408 §6).
          return { state: row.state as ApplicationState, changed: false };
        }
        if (row.state === 'submitted')
          return { state: row.state as ApplicationState, changed: false };
        if (!OBSERVABLE.includes(row.state)) {
          throw new AppError('conflict', 'Application cannot be marked submitted', [
            { path: 'state', code: row.state },
          ]);
        }
        // T-821: a stored form that may not be used (its posting changed and the new form is not
        // read yet, or never will be) was not the form of this submit: the snapshot names none.
        const formSchemaId = row.jobId === null ? null : await usableFormSchemaId(tx, row.jobId);
        return recordObservedSubmit(tx, userId, applicationId, formSchemaId, key);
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
          trace: currentOrigin(),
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

    async resumeArtifact(userId, applicationId, fileId): Promise<InlineResume> {
      const assertCurrent = async (tx: Tx) => {
        const [row] = await tx
          .select({ state: applications.state })
          .from(applications)
          .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)));
        if (row === undefined) throw new AppError('not_found', 'Not found');
        if (row.state !== 'approved') throw notReady(row.state);
        if (!(await approvalIsCurrent(tx, applicationId))) throw notReady('approval_stale');
      };
      const stored = await opts.db.withUserTx(userId, async (t) => {
        const tx = db(t);
        const [owned] = await tx
          .select({ id: applications.id })
          .from(applications)
          .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)));
        if (owned === undefined) throw new AppError('not_found', 'Not found');
        // Only this application's rendered resume; any other file id of the user is 404.
        const art = await findResumeArtifactFile(tx, applicationId, fileId);
        if (art === null) throw new AppError('not_found', 'Not found');
        await assertCurrent(tx);
        return art;
      });
      // Rendered again (KMS and object-store I/O, outside any transaction): only the artifact the
      // current content records is served, so an older one of the same application is refused.
      const format = stored.mime === DOCX_MIME ? 'docx' : 'pdf';
      const r = await opts.documents.ensureResume(userId, applicationId, format);
      if (r === null || r.fileId !== fileId || r.sha256 !== stored.contentSha256) {
        throw new AppError('conflict', 'The resume changed; ask for a new plan', [
          { path: 'file', code: 'changed' },
        ]);
      }
      // Still approved and current when served; the reads are traceable, and a failed audit
      // write refuses the read.
      await opts.db.withUserTx(userId, async (t) => {
        const tx = db(t);
        await assertCurrent(tx);
        for (const action of ['artifact.downloaded', 'extension.file_read'] as const) {
          await writeAudit(tx, {
            userId,
            actor: `user:${userId}`,
            action,
            target: { type: 'file', id: r.fileId },
            reason: 'extension_fill',
          });
        }
      });
      return {
        name: r.filename,
        mimeType: r.mimeType,
        sha256: r.sha256,
        size: r.bytes.length,
        contentBase64: r.bytes.toString('base64'),
      };
    },

    saveJob: (tx, userId, url, title) => {
      const u = normalizePageUrl(url);
      return saveLink(db(tx), userId, u.href, title.trim().slice(0, 300));
    },
  };
}
