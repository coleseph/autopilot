/**
 * Account deletion workflow and its daily scheduler (T-210, docs/design/T-210.md 3.2).
 * Each engine step runs as a checkpointed DBOS step, so a crash resumes after the last finished
 * step. The external hooks step retries for about 72 hours (design section 5) before the request is
 * marked `failed`; the database delete never runs until every hook has succeeded.
 */
import { currentTraceId } from '@autopilot/observability';
import { DBOS } from '@dbos-inc/dbos-sdk';
import { deletionRequests, type DataAccess } from '@autopilot/db';
import { and, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { defineWorkflow, type WorkflowDefinition } from '../workflows/define.js';
import { step } from '../workflows/steps.js';
import {
  deleteUserObjects,
  failDeletion,
  finishDeletion,
  lockDeletion,
  recordDeletion,
  runHooks,
  summariseConsents,
  type DeletionDeps,
} from './deletion.js';
import { deleteDownloadCopy, expireExport, runExport, type ExportDeps } from './export.js';

export const AccountDeletionInput = z.object({ userId: z.uuid(), requestId: z.uuid() });
export type AccountDeletionInput = z.infer<typeof AccountDeletionInput>;

/** About 72 hours: 60 s doubling to a 1 h cap, 80 attempts. */
export const HOOK_RETRY = {
  maxAttempts: 80,
  intervalSeconds: 60,
  backoffRate: 2,
  maxIntervalSeconds: 3600,
} as const;

export const deletionWorkflowId = (requestId: string): string => `account-deletion:${requestId}`;

export function registerAccountDeletion(
  deps: DeletionDeps,
): WorkflowDefinition<AccountDeletionInput> {
  return defineWorkflow('account.deletion', AccountDeletionInput, async ({ userId, requestId }) => {
    await step('lock', () => lockDeletion(deps, userId, requestId), { retry: false });
    let completedAt: string;
    try {
      const hooks = await step('hooks', () => runHooks(deps, userId), { retry: HOOK_RETRY });
      const objectsDeleted = await step('objects', () => deleteUserObjects(deps, userId));
      const consents = await step('consents', () => summariseConsents(deps, userId));
      completedAt = await step('finish', () =>
        finishDeletion(deps, userId, requestId, { hooks, objectsDeleted, consents }),
      );
    } catch (error) {
      await step('fail', () => failDeletion(deps, userId, requestId));
      throw error;
    }
    // Outside the try: the account is already gone, so a ledger failure must not mark it failed.
    // Retried with backoff; the run stays pending (and alerts) until the entry is written.
    await step('ledger', () => recordDeletion(deps, userId, requestId, completedAt), {
      retry: HOOK_RETRY,
    });
    return { requestId, status: 'completed' };
  });
}

export interface DueDeletion {
  requestId: string;
  userId: string;
}

/** Scheduled requests whose grace period has ended, on the database clock. */
export function findDueDeletions(data: DataAccess, limit = 100): Promise<DueDeletion[]> {
  return data.withSystemTx(
    {
      scope: 'deletion_scheduler',
      reason: 'list due account deletions',
      traceId: currentTraceId() ?? randomUUID(),
    },
    async (tx) => {
      const rows = await tx
        .select({ id: deletionRequests.id, userId: deletionRequests.userId })
        .from(deletionRequests)
        .where(
          and(
            eq(deletionRequests.status, 'scheduled'),
            sql`${deletionRequests.scheduledFor}::timestamptz <= now()`,
          ),
        )
        .limit(limit);
      return rows.flatMap((r) =>
        r.userId === null ? [] : [{ requestId: r.id, userId: r.userId }],
      );
    },
  );
}

/** Starts one workflow per due request. The id is the request id, so repeated ticks run each once. */
export async function scheduleDueDeletions(
  data: DataAccess,
  workflow: Pick<WorkflowDefinition<AccountDeletionInput>, 'start'>,
): Promise<number> {
  const due = await findDueDeletions(data);
  for (const d of due)
    await workflow.start(
      { userId: d.userId, requestId: d.requestId },
      { workflowId: deletionWorkflowId(d.requestId) },
    );
  return due.length;
}

export const DataExportInput = z.object({ userId: z.uuid(), exportId: z.uuid() });
export type DataExportInput = z.infer<typeof DataExportInput>;

/**
 * Data export (T-210 design 2.1).
 *
 * 1. `export`: one checkpointed step with no retry. `runExport` marks the job `failed` on any
 *    error (fail closed, design section 4), and the user can request a new export.
 * 2. A durable sleep until the archive's expiry (DBOS keeps the timer across restarts).
 * 3. `expire`: deletes the archive and marks the job `expired`. The row itself is kept for a year
 *    and purged by the retention job.
 */
export function registerDataExport(
  deps: ExportDeps,
  variant?: string,
): WorkflowDefinition<DataExportInput> {
  const name = `privacy.export${variant ? `.${variant}` : ''}`;
  return defineWorkflow(name, DataExportInput, async ({ userId, exportId }) => {
    const ready = await step(
      'export',
      async () => {
        const r = await runExport(deps, userId, exportId);
        return { objectKey: r.objectKey, expiresAt: r.expiresAt.toISOString() };
      },
      { retry: false },
    );
    const wait = new Date(ready.expiresAt).getTime() - (deps.now?.() ?? new Date()).getTime();
    if (wait > 0) await DBOS.sleepms(wait);
    const expired = await step('expire', () => expireExport(deps, userId, exportId));
    return { exportId, objectKey: ready.objectKey, expired };
  });
}

export const ExportDownloadCleanupInput = z.object({
  userId: z.uuid(),
  exportId: z.uuid(),
  nonce: z.uuid(),
  deleteAfterMs: z.int().positive(),
});
export type ExportDownloadCleanupInput = z.infer<typeof ExportDownloadCleanupInput>;

/**
 * Deletes one decrypted download copy once its link has expired (T-210 part 6b). The API enqueues
 * this before it stages the copy, so a crash after staging still ends in a delete. The bucket's
 * `exports-tmp/` lifecycle rule stays as the backstop.
 */
export function registerExportDownloadCleanup(
  deps: Pick<ExportDeps, 'store' | 'now'>,
  variant?: string,
): WorkflowDefinition<ExportDownloadCleanupInput> {
  const name = `privacy.export_download_cleanup${variant ? `.${variant}` : ''}`;
  return defineWorkflow(
    name,
    ExportDownloadCleanupInput,
    async ({ userId, exportId, nonce, deleteAfterMs }) => {
      const wait = deleteAfterMs - (deps.now?.() ?? new Date()).getTime();
      if (wait > 0) await DBOS.sleepms(wait);
      await step('delete', () => deleteDownloadCopy(deps, userId, exportId, nonce));
      return { exportId, deleted: true };
    },
  );
}
