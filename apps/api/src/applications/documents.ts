/**
 * Rendered resume files (T-704 part 2, docs/design/T-704.md section 7). Rendering happens here, in
 * the API, because only the API may seal objects under the user's DEK (ADR-0026: the general worker
 * has no data-key grant).
 *
 * 1. The user's key is fetched before any transaction (KMS is I/O).
 * 2. One user transaction (RLS) reads the draft and the header fields; another user's application
 *    reads as absent and answers 404.
 * 3. The header is assembled by code from the account name and the answer bank. It never reaches a
 *    model or a log and is stored only inside the sealed file.
 * 4. The bounded renderer runs outside any transaction. Equal input gives equal bytes, so a
 *    stored artifact with the same hash is reused and nothing is uploaded again.
 * 5. A new file is sealed and uploaded, then recorded. A request that loses a race to record the
 *    same content deletes the object it uploaded (no orphan) and answers the winner's file.
 *
 * Audit: `artifact.rendered` when a file is recorded, `artifact.downloaded` on every download. Both
 * name the files row (whose sha256 is the content hash) and carry the trace id; no text.
 */
import { AppError, type FirstResume, type ResumeFormat } from '@autopilot/contracts';
import { composeBaseResume, type BaseResume, type TailoredResume } from '@autopilot/core';
import { objectKeyFor, uuidv7, type UserKeyring } from '@autopilot/crypto';
import {
  findRenderedArtifact,
  loadBaseResumeInputs,
  loadResumeHeader,
  loadResumeRenderInputs,
  recordRenderedArtifact,
  type Tx,
} from '@autopilot/db';
import { RenderRefusedError, renderResume } from '@autopilot/documents';
import { writeAudit } from '@autopilot/observability';
import type { Database, UserTx } from '../deps';
import type { ObjectStore } from '../files/ports';
import type { DocumentsService, RenderedResume } from './documents-types';

export type { DocumentsService, RenderedResume, ResumeFile } from './documents-types';

export interface DocumentsDeps {
  readonly db: Database;
  readonly keyring: Pick<UserKeyring, 'get'>;
  readonly store: ObjectStore;
  /**
   * Requests allowed in this process at once (render plus its I/O); more answer 429. Rendering is
   * synchronous and runs on every request, cache hits included, so this bounds event-loop time.
   */
  readonly maxInFlight?: number;
}

export const DEFAULT_MAX_IN_FLIGHT_RENDERS = 2;

/** Same reference shape as files/service.ts, so getServerObject opens these files too. */
const fileRef = (userId: string, rowId: string) => ({
  userId,
  table: 'files',
  column: 'object',
  rowId,
});

const db = (tx: UserTx): Tx => tx as Tx;

/** Renders the resume; a refusal from the renderer becomes a conflict the caller can show. */
function renderOrConflict(inputs: {
  readonly name: string | null;
  readonly contact: Parameters<typeof renderResume>[0]['contact'];
  readonly resume: unknown;
}): ReturnType<typeof renderResume> {
  try {
    return renderResume(
      { name: inputs.name ?? '', contact: inputs.contact },
      inputs.resume as TailoredResume,
    );
  } catch (err) {
    if (err instanceof RenderRefusedError)
      throw new AppError('conflict', 'The resume could not be rendered', [
        { path: 'resume', code: err.code },
      ]);
    throw err;
  }
}

function toFirstResume(r: BaseResume): FirstResume {
  return {
    sections: r.doc.sections.map((s) => ({
      itemId: s.roleId,
      kind: s.header.kind ?? 'role',
      title: s.header.title,
      employer: s.header.employer,
      startDate: s.header.startDate,
      endDate: s.header.endDate,
      isCurrent: s.header.isCurrent,
      lines: s.bullets.map((b) => ({ factId: b.factIds[0] ?? '', text: b.text })),
    })),
    skills: [...r.doc.skills],
    leftOut: r.leftOut.map((l) => ({ factId: l.factId, code: l.code })),
  };
}

export function createDocumentsService(deps: DocumentsDeps): DocumentsService {
  const max = deps.maxInFlight ?? DEFAULT_MAX_IN_FLIGHT_RENDERS;
  let inFlight = 0;
  const bounded = async <T>(run: () => Promise<T>): Promise<T> => {
    if (inFlight >= max)
      throw new AppError('rate_limited', 'Too many files being prepared; try again shortly', [
        { path: 'resume', code: 'busy' },
      ]);
    inFlight += 1;
    try {
      return await run();
    } finally {
      inFlight -= 1;
    }
  };
  const resumeFile: DocumentsService['resumeFile'] = (userId, applicationId, format) =>
    bounded(async () => {
      const r = await ensure(userId, applicationId, format);
      if (r === null) throw new AppError('not_found', 'no draft for this application yet');
      await deps.db.withUserTx(userId, (tx) =>
        writeAudit(db(tx), {
          userId,
          actor: `user:${userId}`,
          action: 'artifact.downloaded',
          target: { type: 'file', id: r.fileId },
          reason: 'user_request',
        }),
      );
      return {
        filename: r.filename,
        mimeType: r.mimeType,
        sha256: r.sha256,
        size: r.bytes.length,
        contentBase64: r.bytes.toString('base64'),
      };
    });
  const ensureResume: DocumentsService['ensureResume'] = (userId, applicationId, format) =>
    bounded(() => ensure(userId, applicationId, format));
  const loadFirst = (userId: string): Promise<BaseResume> =>
    deps.db.withUserTx(userId, async (tx) =>
      composeBaseResume(await loadBaseResumeInputs(db(tx), userId)),
    );
  const firstResume: DocumentsService['firstResume'] = async (userId) => {
    const first = await loadFirst(userId);
    // D9: the document is given out only when its report is ok, the preview included.
    if (!first.report.ok)
      throw new AppError('conflict', 'The first resume could not be made', [
        { path: 'resume', code: 'invalid' },
      ]);
    return toFirstResume(first);
  };
  const firstResumeFile: DocumentsService['firstResumeFile'] = (userId, format) =>
    bounded(async () => {
      const { first, header } = await deps.db.withUserTx(userId, async (tx) => ({
        first: composeBaseResume(await loadBaseResumeInputs(db(tx), userId)),
        header: await loadResumeHeader(db(tx), userId),
      }));
      const conflict = (code: string): AppError =>
        new AppError('conflict', 'The first resume could not be made', [{ path: 'resume', code }]);
      if (first.doc.sections.length === 0) throw conflict('no_confirmed_facts');
      if (header.name === null) throw conflict('name_missing');
      if (!first.report.ok) throw conflict('invalid');
      const file = renderOrConflict({ ...header, resume: first.doc })[format];
      await deps.db.withUserTx(userId, (tx) =>
        writeAudit(db(tx), {
          userId,
          actor: `user:${userId}`,
          action: 'resume.base_downloaded',
          target: { type: 'user', id: userId },
          reason: 'user_request',
        }),
      );
      return {
        filename: `resume.${format}`,
        mimeType: file.mime,
        sha256: file.sha256,
        size: file.bytes.length,
        contentBase64: file.bytes.toString('base64'),
      };
    });
  return { resumeFile, ensureResume, firstResume, firstResumeFile };

  async function ensure(
    userId: string,
    applicationId: string,
    format: ResumeFormat,
  ): Promise<RenderedResume | null> {
    const key = await deps.keyring.get(userId);
    const inputs = await deps.db.withUserTx(userId, (tx) =>
      loadResumeRenderInputs(db(tx), applicationId),
    );
    if (inputs === null) return null;

    const rendered = renderOrConflict(inputs);
    const file = rendered[format];
    const filename = `resume.${format}`;

    const found = await deps.db.withUserTx(userId, (tx) =>
      findRenderedArtifact(db(tx), applicationId, file.sha256),
    );
    let fileId = found?.fileId ?? null;
    if (fileId === null) {
      const newId = uuidv7();
      const objectKey = objectKeyFor(userId, 'artifact', newId);
      await deps.store.put('clean', objectKey, key.encrypt(fileRef(userId, newId), file.bytes));
      const stored = await deps.db
        .withUserTx(userId, async (tx) => {
          const r = await recordRenderedArtifact(db(tx), {
            userId,
            applicationId,
            fileId: newId,
            objectKey,
            filename,
            mime: file.mime,
            sizeBytes: file.bytes.length,
            contentSha256: file.sha256,
            factIds: inputs.citedFactIds,
            promptVersion: inputs.promptVersion,
          });
          if (r.created)
            await writeAudit(db(tx), {
              userId,
              actor: `user:${userId}`,
              action: 'artifact.rendered',
              target: { type: 'file', id: r.fileId },
              reason: 'user_request',
            });
          return r;
        })
        .catch(async (err: unknown) => {
          await deps.store.delete('clean', objectKey);
          throw err;
        });
      if (!stored.created) await deps.store.delete('clean', objectKey);
      fileId = stored.fileId;
    }
    return { fileId, filename, mimeType: file.mime, sha256: file.sha256, bytes: file.bytes };
  }
}
