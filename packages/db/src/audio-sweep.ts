/**
 * Audio sweeper storage (T-602 design section 3). Runs under system scope `audio_sweep`, whose
 * policies (migration 0041) show only `purpose = 'audio'` files older than 23 h 30 min on the
 * database clock, whatever their scan status, and the sessions that link them.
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
    SELECT id, object_key FROM files ORDER BY created_at, id LIMIT ${Math.trunc(limit)}`);
  return res.rows.map((r) => ({ fileId: r.id, objectKey: r.object_key }));
}

/**
 * Called after the objects are gone from both buckets: unlinks the session (so the foreign key no
 * longer blocks) and deletes the file row. Returns false when the file was already gone.
 */
export async function finishAudioSweep(tx: Tx, fileId: string): Promise<boolean> {
  await tx.execute(sql`
    UPDATE practice_sessions SET audio_file_id = NULL, audio_deleted_at = now()
     WHERE audio_file_id = ${fileId}`);
  const res = await tx.execute(sql`DELETE FROM files WHERE id = ${fileId}`);
  return (res.rowCount ?? 0) > 0;
}
