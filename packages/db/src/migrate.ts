/**
 * Applies migrations in packages/db/migrations (T-101).
 *
 * Policy (expand/contract): a merged migration is never edited. Changes ship as
 * new files: first expand (add nullable column / new table / backfill), deploy,
 * then contract (drop the old shape) in a later release. Every user-owned table
 * gets its RLS policy in the same migration that creates it.
 *
 * Re-running is a no-op: applied migrations are recorded in
 * drizzle.__drizzle_migrations by hash.
 */
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type pg from 'pg';
import { createDatabase, createPool } from './client.js';

export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../migrations', import.meta.url));

export async function runMigrations(pool: pg.Pool): Promise<void> {
  await migrate(createDatabase(pool), { migrationsFolder: MIGRATIONS_FOLDER });
}

/** Migrate the database at `connectionString` (deploy step / local dev). */
export async function migrateDatabase(connectionString: string): Promise<void> {
  const pool = createPool({ connectionString, max: 1, applicationName: 'autopilot-migrator' });
  try {
    await runMigrations(pool);
  } finally {
    await pool.end();
  }
}
