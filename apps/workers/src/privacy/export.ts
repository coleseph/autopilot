/**
 * Data export archive (T-210 part 5, docs/design/T-210.md section 2): collect every user-owned
 * table from the register-derived plan under the user's own RLS scope, decrypt the `E` columns
 * with the user's DEK, build `manifest.json` + `tables/<table>.json` as a ZIP, encrypt the archive
 * with the same DEK and store it at `exports/<userId>/<exportId>.zip.enc`. Part 6b adds the user's
 * clean files (`files/<fileId>-<name>`, decrypted when DEK-encrypted; never traces or exports) and
 * enqueues the ready notification in the same transaction that marks the job ready.
 *
 * Fails closed: if the DEK cannot be unwrapped or any value fails to decrypt, the export is
 * `failed` and nothing is stored (design 4: never ship ciphertext or blanks). The key is fetched
 * before any transaction (KMS is I/O), and no transaction is held across the store call.
 */
import {
  buildExportPlan,
  buildManifest,
  EXPORT_CONTEXT_TABLES,
  EXPORT_FILE_PURPOSES,
  EXPORT_TTL_DAYS,
  exportArchiveRef,
  exportFileEntryName,
  exportObjectKey,
  exportTempKey,
  fileObjectRef,
  withheldFor,
  type ExportManifest,
  type ExportTablePlan,
  type WithheldEntry,
} from '@autopilot/core';
import { isStagingCiphertext, type UserKey, type UserKeyring } from '@autopilot/crypto';
import {
  decryptField,
  enqueueOutbox,
  exportJobs,
  files,
  type DataAccess,
  type Tx,
} from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { buildZip, type ZipEntry } from './zip.js';

export interface ExportStore {
  /** Reads a stored object (the user's files); null when it does not exist. */
  get(objectKey: string): Promise<Uint8Array | null>;
  /** Writes the sealed archive (SSE-KMS on top in S3). */
  put(objectKey: string, body: Uint8Array): Promise<void>;
  /** Deletes the archive at expiry; deleting a missing object is not an error. */
  delete(objectKey: string): Promise<void>;
}

export interface ExportDeps {
  readonly data: DataAccess;
  readonly keyring: Pick<UserKeyring, 'get'>;
  readonly store: ExportStore;
  readonly now?: () => Date;
  /** Defaults to the register-derived plan; tests may narrow it. */
  readonly plan?: readonly ExportTablePlan[];
}

export type ExportRow = Record<string, unknown>;

export const EXPORT_PAGE_SIZE = 1_000;
const IDENT = /^[a-z_][a-z0-9_]{0,62}$/u;

export { EXPORT_TTL_DAYS, exportArchiveRef, exportObjectKey };

export class ExportNotAllowedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExportNotAllowedError';
  }
}

const scope = (reason: string, userId: string) => ({
  scope: 'workflow_step' as const,
  userId,
  reason,
  trace: currentOrigin(),
});

/** Step 1: `queued` (or a retried `running`) becomes `running`; anything else is refused. */
export async function startExport(
  deps: ExportDeps,
  userId: string,
  exportId: string,
): Promise<void> {
  const rows = await deps.data.withSystemTx(scope('start export', userId), (tx) =>
    tx
      .update(exportJobs)
      .set({ status: 'running' })
      .where(
        and(
          eq(exportJobs.id, exportId),
          eq(exportJobs.userId, userId),
          inArray(exportJobs.status, ['queued', 'running']),
        ),
      )
      .returning({ id: exportJobs.id }),
  );
  if (rows.length === 0) throw new ExportNotAllowedError('export is not queued');
}

function plainValue(v: unknown): unknown {
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'bigint') return v.toString();
  if (Buffer.isBuffer(v)) return { base64: v.toString('base64') };
  return v;
}

/** Rows per withheld column, keyed `table.column`; filled while the tables are collected. */
type WithheldCounts = Map<string, WithheldEntry>;

/** Tables whose row is named by another column than `id` (T-1016): the key that pages and names the row. */
const ROW_KEY: Readonly<Record<string, string>> = {
  mail_forwards: 'message_id',
  mail_destinations: 'user_id',
};

async function collectTable(
  tx: Tx,
  key: UserKey,
  userId: string,
  t: ExportTablePlan,
  withheld: WithheldCounts,
): Promise<ExportRow[]> {
  if (!IDENT.test(t.table)) throw new Error(`bad table name ${t.table}`);
  const kept = t.columns.filter((c) => c.treatment !== 'omit');
  for (const c of kept) if (!IDENT.test(c.name)) throw new Error(`bad column name ${c.name}`);
  const rowKey = ROW_KEY[t.table] ?? 'id';
  const names = [...new Set([rowKey, ...kept.map((c) => c.name)])];
  const owner = t.table === 'users' ? 'id' : 'user_id';
  const select = sql.join(
    names.map((n) => sql.identifier(n)),
    sql`, `,
  );
  const out: ExportRow[] = [];
  let after: string | null = null;
  for (;;) {
    const page: { rows: ExportRow[] } = await tx.execute<ExportRow>(sql`
      SELECT ${select} FROM ${sql.identifier(t.table)}
       WHERE ${sql.identifier(owner)} = ${userId}
         ${after === null ? sql`` : sql`AND ${sql.identifier(rowKey)} > ${after}`}
       ORDER BY ${sql.identifier(rowKey)} LIMIT ${EXPORT_PAGE_SIZE}`);
    for (const row of page.rows) {
      const rowId = String(row[rowKey]);
      const clean: ExportRow = {};
      for (const c of kept) {
        const v = row[c.name];
        const held = withheldFor(t.table, c.name);
        if (
          c.treatment === 'decrypt' &&
          held !== undefined &&
          v instanceof Uint8Array &&
          isStagingCiphertext(v)
        ) {
          clean[c.name] = null;
          const k = `${t.table}.${c.name}`;
          const entry: WithheldEntry = withheld.get(k) ?? {
            table: held.table,
            column: held.column,
            rows: 0,
            reason: held.reason,
            note: held.note,
          };
          withheld.set(k, { ...entry, rows: entry.rows + 1 });
        } else if (c.treatment === 'decrypt') {
          clean[c.name] =
            v === null || v === undefined
              ? null
              : decryptField(
                  key,
                  { userId, table: t.table, column: c.name, rowId },
                  v as Uint8Array,
                );
        } else {
          clean[c.name] = plainValue(v);
        }
      }
      if (!kept.some((c) => c.name === rowKey)) clean[rowKey] = rowId;
      out.push(clean);
    }
    if (page.rows.length < EXPORT_PAGE_SIZE) return out;
    after = String(page.rows.at(-1)?.[rowKey]);
  }
}

/** Job context next to the user's own applications and matches only (AB-03, AB-15). */
async function addJobContext(tx: Tx, rows: ExportRow[]): Promise<void> {
  const ids = [...new Set(rows.map((r) => r['job_id']).filter((v) => typeof v === 'string'))];
  if (ids.length === 0) return;
  const res = await tx.execute<{
    id: string;
    title: string;
    canonical_url: string | null;
    company: string | null;
  }>(sql`
    SELECT j.id, j.title, j.canonical_url, c.name AS company
      FROM jobs j LEFT JOIN companies c ON c.id = j.company_id
     WHERE j.id = ANY(${`{${ids.join(',')}}`}::uuid[])`);
  const byId = new Map(res.rows.map((j) => [j.id, j]));
  for (const r of rows) {
    const j = typeof r['job_id'] === 'string' ? byId.get(r['job_id']) : undefined;
    r['job'] =
      j === undefined
        ? null
        : { jobId: j.id, title: j.title, companyName: j.company, canonicalUrl: j.canonical_url };
  }
}

export interface ExportFile {
  readonly name: string;
  readonly data: Uint8Array;
}

/**
 * Step 2b: the user's clean files of exported purposes, read under the user's scope, fetched
 * outside any transaction and decrypted when DEK-encrypted. A missing object or a failed decrypt
 * throws, so the export fails closed instead of shipping a hole (design 4).
 */
export async function collectFiles(
  deps: ExportDeps,
  key: UserKey,
  userId: string,
): Promise<ExportFile[]> {
  const rows = await deps.data.withSystemTx(scope('export files', userId), (tx) =>
    tx
      .select({
        id: files.id,
        objectKey: files.objectKey,
        originalFilename: files.originalFilename,
        dekEncrypted: files.dekEncrypted,
      })
      .from(files)
      .where(
        and(
          eq(files.userId, userId),
          eq(files.scanStatus, 'clean'),
          inArray(files.purpose, [...EXPORT_FILE_PURPOSES]),
        ),
      )
      .orderBy(files.id),
  );
  const out: ExportFile[] = [];
  for (const row of rows) {
    const body = await deps.store.get(row.objectKey);
    if (body === null) throw new Error(`file object missing for ${row.id}`);
    out.push({
      name: exportFileEntryName(row.id, row.originalFilename),
      data: row.dekEncrypted ? key.decrypt(fileObjectRef(userId, row.id), body) : body,
    });
  }
  return out;
}

/** Step 2: every planned table, one short transaction per table. */
export async function collectExport(
  deps: ExportDeps,
  key: UserKey,
  userId: string,
): Promise<{ tables: Map<string, ExportRow[]>; withheld: WithheldEntry[] }> {
  const plan = deps.plan ?? buildExportPlan();
  const tables = new Map<string, ExportRow[]>();
  const withheld: WithheldCounts = new Map();
  for (const t of plan) {
    if (t.excluded !== undefined) continue;
    const rows = await deps.data.withSystemTx(scope(`export ${t.table}`, userId), async (tx) => {
      const collected = await collectTable(tx, key, userId, t, withheld);
      if (EXPORT_CONTEXT_TABLES.includes(t.table)) await addJobContext(tx, collected);
      return collected;
    });
    tables.set(t.table, rows);
  }
  return { tables, withheld: [...withheld.values()] };
}

export function buildExportArchive(args: {
  exportId: string;
  userId: string;
  now: Date;
  plan: readonly ExportTablePlan[];
  tables: ReadonlyMap<string, readonly ExportRow[]>;
  files?: readonly ExportFile[];
  withheld?: readonly WithheldEntry[];
}): { archive: Uint8Array; manifest: ExportManifest } {
  const rowCounts: Record<string, number> = {};
  const entries: ZipEntry[] = [];
  const enc = new TextEncoder();
  for (const [table, rows] of [...args.tables].sort(([a], [b]) => a.localeCompare(b))) {
    rowCounts[table] = rows.length;
    entries.push({ name: `tables/${table}.json`, data: enc.encode(JSON.stringify(rows, null, 1)) });
  }
  const manifest = buildManifest({
    exportId: args.exportId,
    userId: args.userId,
    now: args.now,
    plan: args.plan,
    rowCounts,
    files: args.files?.length ?? 0,
    ...(args.withheld === undefined ? {} : { withheld: args.withheld }),
  });
  for (const f of args.files ?? []) entries.push({ name: f.name, data: f.data });
  entries.unshift({ name: 'manifest.json', data: enc.encode(JSON.stringify(manifest, null, 2)) });
  return { archive: buildZip(entries), manifest };
}

export async function markExportReady(
  deps: ExportDeps,
  userId: string,
  exportId: string,
): Promise<Date> {
  const expiresAt = new Date((deps.now?.() ?? new Date()).getTime() + EXPORT_TTL_DAYS * 86_400_000);
  await deps.data.withSystemTx(scope('export ready', userId), async (tx) => {
    const rows = await tx
      .update(exportJobs)
      .set({ status: 'ready', expiresAt })
      .where(and(eq(exportJobs.id, exportId), eq(exportJobs.status, 'running')))
      .returning({ id: exportJobs.id });
    // Same transaction: the user is told exactly when the job turns ready, and only once.
    if (rows.length === 1)
      await enqueueOutbox(tx, {
        userId,
        topic: 'notify.export_ready',
        payload: { exportId, userId },
        trace: currentOrigin(),
        idempotencyKey: `export_ready:${exportId}`,
      });
  });
  return expiresAt;
}

export async function markExportFailed(
  deps: ExportDeps,
  userId: string,
  exportId: string,
): Promise<void> {
  await deps.data.withSystemTx(scope('export failed', userId), (tx) =>
    tx
      .update(exportJobs)
      .set({ status: 'failed' })
      .where(and(eq(exportJobs.id, exportId), eq(exportJobs.status, 'running'))),
  );
}

export interface ExportResult {
  readonly objectKey: string;
  readonly manifest: ExportManifest;
  readonly expiresAt: Date;
}

/** Collect, archive, seal and store one export; on any failure the job is `failed` and nothing is stored. */
export async function runExport(
  deps: ExportDeps,
  userId: string,
  exportId: string,
): Promise<ExportResult> {
  await startExport(deps, userId, exportId);
  try {
    const key = await deps.keyring.get(userId);
    const { tables, withheld } = await collectExport(deps, key, userId);
    const exportFiles = await collectFiles(deps, key, userId);
    const { archive, manifest } = buildExportArchive({
      files: exportFiles,
      exportId,
      userId,
      now: deps.now?.() ?? new Date(),
      plan: deps.plan ?? buildExportPlan(),
      tables,
      withheld,
    });
    const sealed = key.encrypt(exportArchiveRef(userId, exportId), archive);
    const objectKey = exportObjectKey(userId, exportId);
    await deps.store.put(objectKey, sealed);
    const expiresAt = await markExportReady(deps, userId, exportId);
    return { objectKey, manifest, expiresAt };
  } catch (err) {
    await markExportFailed(deps, userId, exportId);
    throw err;
  }
}

/**
 * Expiry (design 2.1): deletes the archive and marks the job `expired`. Idempotent: a retried or
 * repeated call finds no `ready` row and only re-deletes the (already missing) object.
 */
export async function expireExport(
  deps: ExportDeps,
  userId: string,
  exportId: string,
): Promise<boolean> {
  await deps.store.delete(exportObjectKey(userId, exportId));
  const rows = await deps.data.withSystemTx(scope('export expired', userId), (tx) =>
    tx
      .update(exportJobs)
      .set({ status: 'expired' })
      .where(
        and(
          eq(exportJobs.id, exportId),
          eq(exportJobs.userId, userId),
          eq(exportJobs.status, 'ready'),
        ),
      )
      .returning({ id: exportJobs.id }),
  );
  return rows.length === 1;
}

/** Deletes one decrypted download copy (design 2.1, watchdog follow-up on #132). Idempotent. */
export async function deleteDownloadCopy(
  deps: Pick<ExportDeps, 'store'>,
  userId: string,
  exportId: string,
  nonce: string,
): Promise<void> {
  await deps.store.delete(exportTempKey(userId, exportId, nonce));
}
