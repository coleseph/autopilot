/**
 * Database side of the audit export (CO-20, TM-OBS-02 second half). Run under system scope
 * `audit_export`. Every read and write goes through the app_audit_export_* SECURITY DEFINER
 * functions (gate app.audit_export): the worker gets pseudonymised JSON lines, never a user id,
 * and has no DML on the cursor. See migration 0075 and docs/design/CO-20.md.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export const AUDIT_EXPORT_STREAMS = ['audit', 'staff'] as const;
export type AuditExportStream = (typeof AUDIT_EXPORT_STREAMS)[number];

export interface AuditExportCursor {
  /** Fence: the advance succeeds only while the cursor is still at this value. */
  readonly seq: number;
  /** SHA-256 (hex) of the last exported object, null before the first one. */
  readonly lastSha256: string | null;
  /** Age of the oldest row that is past the lag and not yet exported; 0 when none. */
  readonly oldestPendingSeconds: number;
}

export interface AuditExportRow {
  readonly id: string;
  /** UTC, microseconds, 'YYYY-MM-DDTHH:MI:SS.UUUUUUZ'; handed back as the cursor unchanged. */
  readonly at: string;
  /** The JSON object to write, already pseudonymised. */
  readonly line: Record<string, unknown>;
}

export async function readAuditExportCursor(
  tx: Tx,
  stream: AuditExportStream,
  lagSeconds: number,
): Promise<AuditExportCursor> {
  const res = await tx.execute<{
    seq: string | number;
    last_sha256: string | null;
    oldest_pending_seconds: number;
  }>(sql`SELECT * FROM app_audit_export_cursor(${stream}, ${Math.trunc(lagSeconds)})`);
  const r = res.rows[0];
  if (r === undefined) throw new Error(`audit export cursor for ${stream} is missing`);
  return {
    seq: Number(r.seq),
    lastSha256: r.last_sha256,
    oldestPendingSeconds: r.oldest_pending_seconds,
  };
}

/** The next rows after the cursor, oldest first, that are at least `lagSeconds` old. */
export async function readAuditExportBatch(
  tx: Tx,
  stream: AuditExportStream,
  limit: number,
  lagSeconds: number,
): Promise<AuditExportRow[]> {
  const res = await tx.execute<{ id: string; at: string; line: Record<string, unknown> }>(
    sql`SELECT * FROM app_audit_export_batch(${stream}, ${Math.trunc(limit)}, ${Math.trunc(lagSeconds)})`,
  );
  return res.rows.map((r) => ({ id: r.id, at: r.at, line: r.line }));
}

export interface AuditExportAdvance {
  readonly stream: AuditExportStream;
  readonly expectedSeq: number;
  /** `at` and `id` of the last row in the object. */
  readonly afterAt: string;
  readonly afterId: string;
  readonly sha256: string;
  /** Rows in the object per UTC day (YYYY-MM-DD). */
  readonly days: Readonly<Record<string, number>>;
}

/** Moves the cursor past an object that is safely written. False: another writer moved it first. */
export async function advanceAuditExport(tx: Tx, a: AuditExportAdvance): Promise<boolean> {
  const res = await tx.execute<{ ok: boolean }>(sql`
    SELECT app_audit_export_advance(${a.stream}, ${a.expectedSeq}::bigint, ${a.afterAt}, ${a.afterId}::uuid,
                                    ${a.sha256}, ${JSON.stringify(a.days)}::jsonb) AS ok`);
  return res.rows[0]?.ok === true;
}

export interface AuditExportGap {
  readonly day: string;
  readonly dbRows: number;
  readonly exportedRows: number;
}

/** UTC days behind the cursor on which the table holds more rows than were exported. */
export async function reconcileAuditExport(
  tx: Tx,
  stream: AuditExportStream,
  days: number,
): Promise<AuditExportGap[]> {
  const res = await tx.execute<{
    day: string | Date;
    db_rows: string | number;
    exported_rows: string | number;
  }>(sql`SELECT * FROM app_audit_export_reconcile(${stream}, ${Math.trunc(days)})`);
  return res.rows.map((r) => ({
    day: r.day instanceof Date ? r.day.toISOString().slice(0, 10) : r.day.slice(0, 10),
    dbRows: Number(r.db_rows),
    exportedRows: Number(r.exported_rows),
  }));
}
