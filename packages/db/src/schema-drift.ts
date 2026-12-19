/**
 * Schema-versus-database drift (T-727, F-23). Migrations are hand-written, so nothing else proves
 * that the Drizzle schema in `src/schema` (which every query is typed against) matches the
 * database the migrations build. This compares, for every Drizzle table: that it exists, each
 * column's name, SQL type and nullability, and each index's name, uniqueness and column list. It
 * reads only the catalogue, so it runs against any migrated database.
 */
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { is, Table } from 'drizzle-orm';
import type pg from 'pg';

export interface SchemaDrift {
  readonly table: string;
  readonly problem: string;
}

interface DbColumn {
  table: string;
  column: string;
  type: string;
  not_null: boolean;
}
interface DbIndex {
  table: string;
  index: string;
  is_unique: boolean;
  columns: string[] | null;
}

const COLUMNS = `
  SELECT c.relname AS table, a.attname AS column,
         format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS not_null
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped`;

const INDEXES = `
  SELECT t.relname AS table, i.relname AS index, x.indisunique AS is_unique,
         array(SELECT pg_get_indexdef(x.indexrelid, k + 1, true)
                 FROM generate_series(0, x.indnkeyatts - 1) k) AS columns
    FROM pg_index x
    JOIN pg_class i ON i.oid = x.indexrelid
    JOIN pg_class t ON t.oid = x.indrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
   WHERE n.nspname = 'public'`;

/** The tables of a Drizzle schema module (every exported `pgTable`). */
export function tablesOf(schema: Record<string, unknown>): PgTable[] {
  return Object.values(schema).filter((v): v is PgTable => is(v, Table));
}

/** Postgres spells some types differently from Drizzle; both sides are reduced to one form. */
export function normalizeType(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^"?public"?\./, '')
    .replaceAll('"', '')
    .replace(/^serial$/, 'integer')
    .replace(/^bigserial$/, 'bigint')
    .replace(/^smallserial$/, 'smallint')
    .replace(/^timestamp(\(\d\))? with time zone$/, 'timestamp with time zone')
    .replace(/^timestamp(\(\d\))? without time zone$/, 'timestamp')
    .replace(/^character varying/, 'varchar')
    .replace(/^character\(/, 'char(')
    .replace(/^double precision$/, 'double precision')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function findSchemaDrift(
  db: Pick<pg.Pool, 'query'>,
  schema: Record<string, unknown>,
  allow: ReadonlySet<string> = new Set(),
): Promise<SchemaDrift[]> {
  const [cols, idx] = await Promise.all([db.query<DbColumn>(COLUMNS), db.query<DbIndex>(INDEXES)]);
  const colMap = new Map<string, DbColumn>();
  for (const c of cols.rows) colMap.set(`${c.table}.${c.column}`, c);
  const tables = new Set(cols.rows.map((c) => c.table));
  const idxMap = new Map<string, DbIndex>();
  for (const i of idx.rows) idxMap.set(`${i.table}.${i.index}`, i);

  const out: SchemaDrift[] = [];
  const add = (table: string, problem: string) => {
    if (!allow.has(`${table}: ${problem}`)) out.push({ table, problem });
  };
  for (const table of tablesOf(schema)) {
    const cfg = getTableConfig(table);
    if (!tables.has(cfg.name)) {
      add(cfg.name, 'table is in the Drizzle schema but not in the database');
      continue;
    }
    for (const col of cfg.columns) {
      const db = colMap.get(`${cfg.name}.${col.name}`);
      if (!db) {
        add(cfg.name, `column ${col.name} is in the schema but not in the database`);
        continue;
      }
      const want = normalizeType(col.getSQLType());
      const have = normalizeType(db.type);
      if (want !== have)
        add(cfg.name, `column ${col.name} is ${have} in the database, ${want} in the schema`);
      const pk = col.primary;
      if (col.notNull !== db.not_null && !pk)
        add(
          cfg.name,
          `column ${col.name} is ${db.not_null ? 'NOT NULL' : 'nullable'} in the database, ${col.notNull ? 'NOT NULL' : 'nullable'} in the schema`,
        );
    }
    const known = new Set(cfg.columns.map((c) => c.name));
    for (const c of cols.rows)
      if (c.table === cfg.name && !known.has(c.column))
        add(cfg.name, `column ${c.column} is in the database but not in the schema`);
    for (const ix of cfg.indexes) {
      const name = ix.config.name;
      const db = idxMap.get(`${cfg.name}.${name}`);
      if (!db) {
        add(cfg.name, `index ${name} is in the schema but not in the database`);
        continue;
      }
      if (ix.config.unique !== db.is_unique)
        add(cfg.name, `index ${name} uniqueness differs from the schema`);
      const want = ix.config.columns.map((c) => ('name' in c ? c.name : ''));
      if (want.every((w) => w !== '')) {
        const have = (db.columns ?? []).map((c) => c.replaceAll('"', ''));
        if (want.join(',') !== have.join(','))
          add(
            cfg.name,
            `index ${name} covers (${have.join(', ')}), the schema says (${want.join(', ')})`,
          );
      }
    }
  }
  return out.sort((a, b) => `${a.table}${a.problem}`.localeCompare(`${b.table}${b.problem}`));
}
