/**
 * Practice audio sweeper (T-602 design section 3, AC 1). Every 15 minutes it deletes every audio
 * file older than 23 h 30 min on the database clock, whatever its scan status and whether or not a
 * session links it, from both buckets, then clears the link and the file row. Objects go first, so
 * a failed delete leaves the row and the next run retries. Idempotent. Audited with a `data.delete`
 * count, as the T-210 purge is. Scheduling is deploy composition (CO-14).
 */
import { finishAudioSweep, listDueAudio, recordSystemCheck, type DataAccess } from '@autopilot/db';
import { currentTraceId, writeAudit } from '@autopilot/observability';
import { randomUUID } from 'node:crypto';
import type { AudioStore } from './audio-store.js';

/** 23 h 30 min: matches the files policy (migration 0043). */
export const AUDIO_MAX_AGE_MS = 23.5 * 3_600_000;
export const AUDIO_SWEEP_BATCH = 100;
export const AUDIO_SWEEP_MAX_BATCHES = 50;

export interface AudioSweepSummary {
  readonly deleted: number;
  /** Files whose object delete failed; they stay and the next run retries. */
  readonly failed: number;
  /** True when the batch cap stopped the run before it ran dry. */
  readonly more: boolean;
}

export async function runAudioSweep(deps: {
  readonly data: DataAccess;
  readonly store: AudioStore;
  readonly now?: () => Date;
  readonly batchSize?: number;
  readonly maxBatches?: number;
}): Promise<AudioSweepSummary> {
  const batchSize = deps.batchSize ?? AUDIO_SWEEP_BATCH;
  const maxBatches = deps.maxBatches ?? AUDIO_SWEEP_MAX_BATCHES;
  const request = { scope: 'audio_sweep' as const, traceId: currentTraceId() ?? randomUUID() };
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
      await deps.data.withSystemTx({ ...request, reason: 'audio sweep list' }, (tx) =>
        listDueAudio(tx, batchSize + skip.size),
      )
    ).filter((d) => !skip.has(d.fileId));
    if (due.length === 0) break;
    for (const f of due.slice(0, batchSize)) {
      try {
        await deps.store.deleteEverywhere(f.objectKey);
      } catch {
        failed += 1;
        skip.add(f.fileId);
        continue;
      }
      const done = await deps.data.withSystemTx(
        { ...request, reason: 'audio sweep unlink' },
        (tx) => finishAudioSweep(tx, f.fileId),
      );
      if (done) deleted += 1;
    }
  }

  if (deleted > 0 || failed > 0) {
    await deps.data.withSystemTx({ ...request, reason: 'audio sweep audit' }, (tx) =>
      writeAudit(tx, {
        userId: null,
        actor: 'system:audio_sweep',
        action: 'data.delete',
        target: {
          type: 'system_scope',
          id: failed > 0 ? `files.audio:${deleted}:failed${failed}` : `files.audio:${deleted}`,
        },
        reason: 'retention',
      }),
    );
  }
  // Transcribe output has no files row: delete anything under stt/ older than 23 h 30 min.
  const cutoff = new Date((deps.now?.() ?? new Date()).getTime() - AUDIO_MAX_AGE_MS);
  let sttDeleted = 0;
  try {
    sttDeleted = await deps.store.deleteSttOlderThan(cutoff);
  } catch {
    failed += 1;
  }
  deleted += sttDeleted;

  // The voice_practice flag needs a recent ok sweep (CO-14): a failed or capped run is not ok.
  await deps.data.withSystemTx({ ...request, reason: 'audio sweep health' }, (tx) =>
    recordSystemCheck(
      tx,
      'audio_sweep',
      failed === 0 && !more,
      failed > 0 ? 'delete_failed' : more ? 'backlog' : null,
    ),
  );
  return { deleted, failed, more };
}
