import { AppError, ResumeImportStats, type ResumeImport } from '@autopilot/contracts';
import {
  createResumeImport,
  enqueueOutbox,
  FileNotReadyError,
  getResumeImport,
  InvalidReferenceError,
  type ResumeImportRow,
  type Tx,
} from '@autopilot/db';
import type { UserTx } from '../deps';
import type { ExperienceService } from './types';

const db = (tx: UserTx): Tx => tx as Tx;

/** Outbox key per import, so a retried create never starts a second workflow. */
export const importOutboxKey = (importId: string): string => `resume_import:${importId}`;

function view(row: ResumeImportRow): ResumeImport {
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

/**
 * Resume import API (docs/design/T-203.md section 3.2). The file id is the only client-supplied
 * reference and the repository checks it under the caller's RLS transaction; another user's file,
 * an unknown id and a non-resume file all return the same 404 so nothing about other users leaks.
 */
export function createExperienceService(): ExperienceService {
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
        return view(row);
      } catch (e) {
        if (e instanceof InvalidReferenceError) throw new AppError('not_found', 'file not found');
        if (e instanceof FileNotReadyError)
          throw new AppError('conflict', 'file is not ready', [
            { path: 'fileId', code: 'file_not_ready' },
          ]);
        throw e;
      }
    },

    async getImport(tx, userId, importId) {
      const row = await getResumeImport(db(tx), importId);
      if (row?.userId !== userId) throw new AppError('not_found', 'import not found');
      return view(row);
    },
  };
}
