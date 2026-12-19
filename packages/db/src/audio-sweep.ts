/**
 * Audio sweeper storage (T-602 design section 3). Runs under system scope `audio_sweep` and only
 * through the SECURITY DEFINER functions of migration 0042, which return ids and object keys for
 * `purpose = 'audio'` files older than 23 h 30 min (DB clock, any scan status) and nothing else.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export interface DueAudio {
  readonly fileId: string;
  readonly objectKey: string;
}

/** Oldest due audio files first; a file whose upload never completed is found by its row. */
export async function listDueAudio(tx: Tx, limit: number): Promise<DueAudio[]> {
  const res = await tx.execute<{ id: string; object_key: string }>(sql`
    SELECT file_id AS id, storage_key AS object_key FROM app_audio_sweep_due(${Math.trunc(limit)})`);
  return res.rows.map((r) => ({ fileId: r.id, objectKey: r.object_key }));
}

/**
 * Called after the objects are gone from both buckets: unlinks the session (so the foreign key no
 * longer blocks) and deletes the file row. Returns false when the file was already gone.
 */
export async function finishAudioSweep(tx: Tx, fileId: string): Promise<boolean> {
  const res = await tx.execute<{ n: number }>(
    sql`SELECT app_audio_sweep_done(ARRAY[${fileId}]::uuid[]) AS n`,
  );
  return (res.rows[0]?.n ?? 0) > 0;
}
