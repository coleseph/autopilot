/**
 * The `audit.export` scheduled job (CO-20, TM-OBS-02 second half). Copies audit_events and
 * staff_audit_events to the Object Lock store, so a database owner who deleted or rewrote rows
 * (the append-only trigger stops the app roles, not the owner) cannot also erase the copy.
 *
 * Design (docs/design/CO-20.md):
 * - Rows come from the app_audit_export_* definer functions under scope `audit_export`: allowlisted
 *   columns, every user id already replaced by a pseudonym inside the database. This code never
 *   sees a user id or a salt and has no DML on the cursor.
 * - One object per batch (at most MAX_ROWS rows and MAX_BODY_BYTES bytes, so one plain PUT carries
 *   it: a multipart upload would need kms:Decrypt, which the workers role must not have). The first
 *   line is a header with the previous object's SHA-256, so a deleted or replaced object breaks the
 *   chain; the SHA-256 in the header chain is over the uncompressed body.
 * - Order: read, PUT, then advance the cursor, fenced on the sequence read. A crash between the PUT
 *   and the advance re-sends the same rows (same key when the rows are the same). A second writer
 *   (a lease that slipped) makes the advance fail, and the job stops with an error.
 * - Rows are read only once they are LAG_SECONDS old: `created_at` is the start of the writing
 *   transaction, so a row can commit later than newer rows. The daily reconciliation catches the
 *   rare row that commits after even that window.
 */
import {
  advanceAuditExport,
  readAuditExportBatch,
  readAuditExportCursor,
  reconcileAuditExport,
  type AuditExportCursor,
  type AuditExportRow,
  type AuditExportStream,
  type DataAccess,
} from '@autopilot/db';
import { type Logger } from '@autopilot/observability';
import { METRIC_EVENTS } from '@autopilot/observability/alert-rules';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

import { currentOrigin } from '@autopilot/observability';
export const LAG_SECONDS = 15 * 60;
export const MAX_ROWS = 500;
/** Uncompressed body cap, far under a single PUT's limit. */
export const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_BATCHES_PER_STREAM = 20;
const STREAMS: readonly AuditExportStream[] = ['audit', 'staff'];
const PREFIX: Record<AuditExportStream, string> = { audit: 'audit', staff: 'staff-audit' };

/** The write side of the store: PUT only. Never reads, lists or deletes. */
export interface AuditSink {
  put(object: {
    readonly key: string;
    readonly body: Uint8Array;
    /** SHA-256 of `body` (the stored bytes), base64, for S3's checksum. */
    readonly checksumSha256: string;
    /** SHA-256 of the uncompressed text, hex: the chain value. */
    readonly chainSha256: string;
  }): Promise<void>;
}

export interface AuditExportDeps {
  readonly data: DataAccess;
  readonly sink: AuditSink;
  /** Carries the lag, failure and gap events the alarms count (infra observability). */
  readonly log: Pick<Logger, 'info' | 'warn'>;
}

export interface AuditExportSummary {
  readonly objects: number;
  readonly rows: number;
}

const scope = (reason: string) => ({
  scope: 'audit_export' as const,
  reason,
  trace: currentOrigin(),
});

export interface BuiltObject {
  readonly key: string;
  readonly gz: Buffer;
  readonly checksumSha256: string;
  readonly chainSha256: string;
  readonly used: readonly AuditExportRow[];
  readonly days: Readonly<Record<string, number>>;
}

const pad = (n: number): string => String(n).padStart(10, '0');

/** Builds one object from the rows read (cut to the byte cap). Pure, so the cap is testable. */
export function buildObject(
  stream: AuditExportStream,
  cursor: AuditExportCursor,
  rows: readonly AuditExportRow[],
): BuiltObject {
  const lines: string[] = [];
  const used: AuditExportRow[] = [];
  let bytes = 0;
  for (const r of rows) {
    const line = JSON.stringify(r.line);
    const size = Buffer.byteLength(line) + 1;
    if (used.length >= MAX_ROWS || (used.length > 0 && bytes + size > MAX_BODY_BYTES)) break;
    if (used.length === 0 && size > MAX_BODY_BYTES)
      throw new Error('one audit row is larger than the object cap');
    lines.push(line);
    used.push(r);
    bytes += size;
  }
  const first = used[0];
  const last = used[used.length - 1];
  if (first === undefined || last === undefined) throw new Error('no rows to export');
  const header = JSON.stringify({
    v: 1,
    stream,
    seq: cursor.seq,
    prev_sha256: cursor.lastSha256,
    count: used.length,
    first: { at: first.at, id: first.id },
    last: { at: last.at, id: last.id },
  });
  const text = `${[header, ...lines].join('\n')}\n`;
  const chainSha256 = createHash('sha256').update(text).digest('hex');
  const gz = gzipSync(Buffer.from(text), { level: 9 });
  const days: Record<string, number> = {};
  for (const r of used) {
    const day = r.at.slice(0, 10);
    days[day] = (days[day] ?? 0) + 1;
  }
  const [y, m, d] = [first.at.slice(0, 4), first.at.slice(5, 7), first.at.slice(8, 10)];
  return {
    key: `${PREFIX[stream]}/${y}/${m}/${d}/${pad(cursor.seq)}-${chainSha256.slice(0, 16)}.jsonl.gz`,
    gz,
    checksumSha256: createHash('sha256').update(gz).digest('base64'),
    chainSha256,
    used,
    days,
  };
}

async function exportStream(
  deps: AuditExportDeps,
  stream: AuditExportStream,
  firstRead: { cursor: AuditExportCursor; rows: AuditExportRow[] },
): Promise<AuditExportSummary> {
  let objects = 0;
  let total = 0;
  let read = firstRead;
  for (let i = 0; i < MAX_BATCHES_PER_STREAM && read.rows.length > 0; i++) {
    const built = buildObject(stream, read.cursor, read.rows);
    await deps.sink.put({
      key: built.key,
      body: built.gz,
      checksumSha256: built.checksumSha256,
      chainSha256: built.chainSha256,
    });
    const last = built.used[built.used.length - 1] as AuditExportRow;
    const moved = await deps.data.withSystemTx(scope('advance audit export cursor'), (tx) =>
      advanceAuditExport(tx, {
        stream,
        expectedSeq: read.cursor.seq,
        afterAt: last.at,
        afterId: last.id,
        sha256: built.chainSha256,
        days: built.days,
      }),
    );
    if (!moved)
      throw new Error(`audit export cursor for ${stream} moved: another writer is active`);
    objects += 1;
    total += built.used.length;
    if (i + 1 < MAX_BATCHES_PER_STREAM)
      read = await deps.data.withSystemTx(scope(`read audit export ${stream}`), async (tx) => ({
        cursor: await readAuditExportCursor(tx, stream, LAG_SECONDS),
        rows: await readAuditExportBatch(tx, stream, MAX_ROWS, LAG_SECONDS),
      }));
    else read = { cursor: read.cursor, rows: [] };
  }
  return { objects, rows: total };
}

/** One run: both streams, each up to MAX_BATCHES_PER_STREAM objects. */
export async function runAuditExport(deps: AuditExportDeps): Promise<AuditExportSummary> {
  // One transaction (one audit row of its own) reads both streams.
  const first = await deps.data.withSystemTx(scope('read audit export'), async (tx) => {
    const out = new Map<AuditExportStream, { cursor: AuditExportCursor; rows: AuditExportRow[] }>();
    for (const stream of STREAMS)
      out.set(stream, {
        cursor: await readAuditExportCursor(tx, stream, LAG_SECONDS),
        rows: await readAuditExportBatch(tx, stream, MAX_ROWS, LAG_SECONDS),
      });
    return out;
  });
  let objects = 0;
  let rows = 0;
  let failure: unknown;
  for (const stream of STREAMS) {
    const read = first.get(stream);
    if (read === undefined) continue;
    deps.log.info('audit export lag', {
      event: METRIC_EVENTS.auditExportLag,
      stream,
      // Seconds past the lag window: about 0 when healthy, growing while the export is stuck.
      ageSeconds: Math.max(0, read.cursor.oldestPendingSeconds - LAG_SECONDS),
    });
    try {
      const s = await exportStream(deps, stream, read);
      objects += s.objects;
      rows += s.rows;
    } catch (err) {
      deps.log.warn('audit export failed', { event: METRIC_EVENTS.auditExportFailed, stream });
      failure ??= err;
    }
  }
  if (failure !== undefined)
    throw failure instanceof Error ? failure : new Error('audit export failed', { cause: failure });
  return { objects, rows };
}

export interface ReconcileSummary {
  readonly gaps: Readonly<Record<AuditExportStream, readonly string[]>>;
}

/**
 * The daily reconciliation: UTC days behind the cursor on which the table holds more rows than
 * were exported (a row that committed after the lag window). The event carries the number of such
 * days per stream (0 included, so the alarm sees the check ran); any value above 0 pages. Only day names and counts leave the database.
 */
export async function runAuditExportReconcile(
  deps: Pick<AuditExportDeps, 'data' | 'log'>,
  days = 30,
): Promise<ReconcileSummary> {
  const gaps = { audit: [] as string[], staff: [] as string[] };
  await deps.data.withSystemTx(scope('reconcile audit export'), async (tx) => {
    for (const stream of STREAMS)
      for (const g of await reconcileAuditExport(tx, stream, days)) gaps[stream].push(g.day);
  });
  for (const stream of STREAMS) {
    const days = gaps[stream].length;
    const fields = { event: METRIC_EVENTS.auditExportGap, stream, count: days };
    if (days > 0) deps.log.warn('audit export has missing days', fields);
    else deps.log.info('audit export reconciled', fields);
  }
  return { gaps };
}
