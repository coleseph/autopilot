import {
  REGISTER,
  REGISTER_HASH,
  type RegisterColumn,
  type RegisterTable,
} from './register.generated.js';

/**
 * Pure export plan (docs/design/T-210.md section 2.2): which user-owned tables and columns go into a
 * data export and how each is treated. Derived from the T-005 register so a new user table cannot
 * ship without a decision about its export.
 */
export type ColumnTreatment = 'plain' | 'decrypt' | 'omit';
export type OmitReason =
  'third_party_credential' | 'keyed_hash' | 'derived_embedding' | 'excluded_table';

export interface ExportColumn {
  name: string;
  treatment: ColumnTreatment;
  reason?: OmitReason;
}

export interface ExportTablePlan {
  table: string;
  /** Excluded wholesale (browser traces of third-party forms); still listed in the manifest. */
  excluded?: OmitReason;
  columns: ExportColumn[];
}

/** Tables never exported: 30-day screenshots of third-party forms (design 2.2). */
export const EXCLUDED_TABLES: ReadonlyMap<string, OmitReason> = new Map([
  ['attempt_traces', 'excluded_table'],
]);

/** Job fields embedded next to the user's own applications and matches; no other global data is exported (AB-03, AB-15). */
export const EXPORT_JOB_CONTEXT = ['jobId', 'title', 'companyName', 'canonicalUrl'] as const;
export const EXPORT_CONTEXT_TABLES: readonly string[] = ['applications', 'matches'];

const EMBEDDING_COLUMNS = new Set(['embedding', 'vector']);

export function columnTreatment(col: RegisterColumn): ExportColumn {
  if (col.flags.includes('K'))
    return { name: col.name, treatment: 'omit', reason: 'third_party_credential' };
  if (col.flags.includes('H')) return { name: col.name, treatment: 'omit', reason: 'keyed_hash' };
  if (EMBEDDING_COLUMNS.has(col.name))
    return { name: col.name, treatment: 'omit', reason: 'derived_embedding' };
  if (col.flags.includes('E')) return { name: col.name, treatment: 'decrypt' };
  return { name: col.name, treatment: 'plain' };
}

export function userOwnedTables(register: readonly RegisterTable[] = REGISTER): RegisterTable[] {
  return register.filter((t) => t.owner === 'user');
}

export function buildExportPlan(register: readonly RegisterTable[] = REGISTER): ExportTablePlan[] {
  return userOwnedTables(register).map((t) => {
    const excluded = EXCLUDED_TABLES.get(t.name);
    return {
      table: t.name,
      ...(excluded ? { excluded } : {}),
      columns: t.columns.map(columnTreatment),
    };
  });
}

export interface OmittedEntry {
  table: string;
  column: string | null;
  reason: OmitReason;
}

/** The `manifest.omitted` list: every excluded table and omitted column with its reason. */
export function omittedEntries(plan: readonly ExportTablePlan[]): OmittedEntry[] {
  return plan.flatMap((t): OmittedEntry[] =>
    t.excluded
      ? [{ table: t.table, column: null, reason: t.excluded }]
      : t.columns.flatMap((c): OmittedEntry[] =>
          c.treatment === 'omit' && c.reason
            ? [{ table: t.table, column: c.name, reason: c.reason }]
            : [],
        ),
  );
}

/**
 * Values left out row by row, with the count (T-810 finding). The only kind: resume text the worker
 * staged under a per-import key that only the API opens (ADR-0026). It is purged or promoted to the
 * user's DEK within a day, and the resume it came from is in the archive as a file. Any other value
 * that does not open still fails the export (design 4).
 */
export const WITHHELD = [
  { table: 'resume_imports', column: 'enc_extracted_text', reason: 'staged_import_text' },
] as const;
export type WithheldReason = (typeof WITHHELD)[number]['reason'];

export interface WithheldEntry {
  table: string;
  column: string;
  rows: number;
  reason: WithheldReason;
}

/** The reason a value of this column may be withheld, or undefined when it never may be. */
export function withheldReason(table: string, column: string): WithheldReason | undefined {
  return WITHHELD.find((w) => w.table === table && w.column === column)?.reason;
}

export interface ExportManifest {
  exportId: string;
  userId: string;
  generatedAt: string;
  registerHash: string;
  tables: Record<string, number>;
  files: number;
  omitted: OmittedEntry[];
  /** Present only when a value was withheld. */
  withheld?: WithheldEntry[];
}

export function buildManifest(args: {
  exportId: string;
  userId: string;
  now: Date;
  plan: readonly ExportTablePlan[];
  rowCounts: Readonly<Record<string, number>>;
  files: number;
  withheld?: readonly WithheldEntry[];
}): ExportManifest {
  const tables: Record<string, number> = {};
  for (const t of args.plan) if (!t.excluded) tables[t.table] = args.rowCounts[t.table] ?? 0;
  return {
    exportId: args.exportId,
    userId: args.userId,
    generatedAt: args.now.toISOString(),
    registerHash: REGISTER_HASH,
    tables,
    files: args.files,
    omitted: omittedEntries(args.plan),
    ...(args.withheld !== undefined && args.withheld.length > 0
      ? { withheld: [...args.withheld] }
      : {}),
  };
}
