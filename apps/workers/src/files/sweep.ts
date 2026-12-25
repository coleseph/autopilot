/**
 * Abandoned upload sweep (T-716 design section 6, AC 4). Hourly it removes every `pending` file
 * older than 24 h on the database clock, with every version of its quarantine object. A client that
 * never calls `complete`, or a scan that never finished, leaves nothing behind.
 *
 * Objects go first, so a failed delete leaves the row and the next run retries; a row that turned
 * clean or quarantined between the list and the delete survives, because the definer function
 * deletes only rows that are still pending and still past 24 h. Then it queues a fresh `files.scan`
 * row for each scan that stalled (design section 4). Idempotent. Audited like the audio
 * sweep: one `data.delete` line with counts, never a file name or key.
 */
import {
  finishAbandonedUploads,
  listAbandonedUploads,
  requeueStalledScans,
  type DataAccess,
} from '@autopilot/db';
import { writeAudit } from '@autopilot/observability';
import type { QuarantineStore } from './quarantine-store.js';

import { currentOrigin } from '@autopilot/observability';
export const FILES_SWEEP_BATCH = 100;
export const FILES_SWEEP_MAX_BATCHES = 50;

export interface FilesSweepSummary {
  readonly deleted: number;
  /** Files whose object delete failed; they stay and the next run retries. */
  readonly failed: number;
  /** True when the batch cap stopped the run before it ran dry. */
  readonly more: boolean;
  /** Stalled scans (pending, requested over an hour ago, under the attempts cap) queued again. */
  readonly requeued: number;
}

async function auditSweep(
  data: DataAccess,
  request: { readonly scope: 'files_sweep'; readonly trace: ReturnType<typeof currentOrigin> },
  deleted: number,
  failed: number,
): Promise<void> {
  await data.withSystemTx({ ...request, reason: 'files sweep audit' }, (tx) =>
    writeAudit(tx, {
      userId: null,
      actor: 'system:files_sweep',
      action: 'data.delete',
      target: {
        type: 'system_scope',
        id:
          failed > 0 ? `files.abandoned:${deleted}:failed${failed}` : `files.abandoned:${deleted}`,
      },
      reason: 'retention',
    }),
  );
}

export async function runFilesSweep(deps: {
  readonly data: DataAccess;
  readonly store: QuarantineStore;
  readonly batchSize?: number;
  readonly maxBatches?: number;
}): Promise<FilesSweepSummary> {
  const batchSize = deps.batchSize ?? FILES_SWEEP_BATCH;
  const maxBatches = deps.maxBatches ?? FILES_SWEEP_MAX_BATCHES;
  const request = { scope: 'files_sweep' as const, trace: currentOrigin() };
  let deleted = 0;
  let failed = 0;
  let more = false;
  const skip = new Set<string>();

  for (let batch = 0; ; batch += 1) {
    if (batch >= maxBatches) {
      more = true;
      break;
    }
    const due = (
      await deps.data.withSystemTx({ ...request, reason: 'files sweep list' }, (tx) =>
        listAbandonedUploads(tx, batchSize + skip.size),
      )
    )
      .filter((d) => !skip.has(d.fileId))
      .slice(0, batchSize);
    if (due.length === 0) break;
    const gone: string[] = [];
    for (const f of due) {
      try {
        await deps.store.deleteAllVersions(f.objectKey);
        gone.push(f.fileId);
      } catch {
        failed += 1;
        skip.add(f.fileId);
      }
    }
    deleted += await deps.data.withSystemTx({ ...request, reason: 'files sweep delete' }, (tx) =>
      finishAbandonedUploads(tx, gone),
    );
  }

  // After the delete, so a file about to be removed is not queued for a scan. Ids only.
  const requeued = await deps.data.withSystemTx(
    { ...request, reason: 'files sweep requeue' },
    (tx) => requeueStalledScans(tx, FILES_SWEEP_BATCH),
  );

  if (deleted > 0 || failed > 0) await auditSweep(deps.data, request, deleted, failed);
  return { deleted, failed, more, requeued };
}
