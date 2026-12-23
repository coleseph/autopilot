/**
 * Upload scan sweep storage (T-716 design sections 5 and 6). Runs under system scope `files_sweep`
 * and only through the SECURITY DEFINER functions of migration 0056. Every row they reach is
 * `pending`: ids, owners, object keys and attempt counts, nothing else.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

/** A scan that fails this many times ends not clean (design section 11); it is swept at 24 h. */
export const MAX_SCAN_ATTEMPTS = 5;

const uuidArray = (ids: readonly string[]) =>
  sql`ARRAY[${sql.join(
    ids.map((i) => sql`${i}`),
    sql`, `,
  )}]::uuid[]`;

export interface PendingFile {
  readonly fileId: string;
  readonly userId: string;
  readonly objectKey: string;
}

export interface StalledScan {
  readonly fileId: string;
  readonly userId: string;
  readonly attempts: number;
}

/** Pending uploads older than 24 h (DB clock), oldest first. */
export async function listAbandonedUploads(tx: Tx, limit: number): Promise<PendingFile[]> {
  const res = await tx.execute<{ file_id: string; user_id: string; storage_key: string }>(
    sql`SELECT file_id, user_id, storage_key FROM app_files_sweep_due(${Math.trunc(limit)})`,
  );
  return res.rows.map((r) => ({ fileId: r.file_id, userId: r.user_id, objectKey: r.storage_key }));
}

/** After every version of the quarantine object is gone. Rows that stopped being pending survive. */
export async function finishAbandonedUploads(tx: Tx, fileIds: readonly string[]): Promise<number> {
  if (fileIds.length === 0) return 0;
  const res = await tx.execute<{ n: number }>(
    sql`SELECT app_files_sweep_done(${uuidArray(fileIds)}) AS n`,
  );
  return res.rows[0]?.n ?? 0;
}

/** Scans requested over an hour ago that are still pending and under the attempts cap. */
export async function listStalledScans(tx: Tx, limit: number): Promise<StalledScan[]> {
  const res = await tx.execute<{ file_id: string; user_id: string; scan_attempts: number }>(
    sql`SELECT file_id, user_id, scan_attempts FROM app_files_sweep_stalled(${Math.trunc(limit)})`,
  );
  return res.rows.map((r) => ({
    fileId: r.file_id,
    userId: r.user_id,
    attempts: r.scan_attempts,
  }));
}

/** Counts one more attempt for each stalled row; call before re-enqueueing the scan. */
export async function bumpScanAttempts(tx: Tx, fileIds: readonly string[]): Promise<number> {
  if (fileIds.length === 0) return 0;
  const res = await tx.execute<{ n: number }>(
    sql`SELECT app_files_sweep_bump(${uuidArray(fileIds)}) AS n`,
  );
  return res.rows[0]?.n ?? 0;
}

/**
 * Queues a fresh `files.scan` row for each stalled scan (requested over an hour ago, still pending,
 * under the cap) and moves its request time forward. Returns how many rows were newly queued.
 */
export async function requeueStalledScans(tx: Tx, limit: number): Promise<number> {
  const res = await tx.execute<{ n: number }>(
    sql`SELECT app_files_sweep_requeue(${Math.trunc(limit)}) AS n`,
  );
  return res.rows[0]?.n ?? 0;
}
