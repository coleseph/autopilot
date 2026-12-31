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
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type pg from 'pg';
import { createDatabase, createPool } from './client.js';
import type { PoolAuth } from './pool-auth.js';
import { setDeployedCommit, setDeployEnv, type DeployEnv } from './send-routes.js';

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

/** Tags of the journal's migrations, in order. */
function journalTags(): string[] {
  const journal = JSON.parse(readFileSync(`${MIGRATIONS_FOLDER}/meta/_journal.json`, 'utf8')) as {
    entries: { tag: string }[];
  };
  return journal.entries.map((e) => e.tag);
}

/** Rows in drizzle's own table: one per migration this database has applied. */
async function appliedCount(pool: pg.Pool): Promise<number> {
  return pool
    .query<{ n: string }>('SELECT count(*)::text AS n FROM drizzle.__drizzle_migrations')
    .then((r) => Number(r.rows[0]?.n ?? 0))
    .catch(() => 0);
}

/**
 * Deploy step (T-702): migrates and returns the tags of the migrations this run applied, so the
 * deploy log names them (names only, never SQL or data). Throws on any failure; each migration
 * runs in its own transaction, so a failure leaves the previous schema in place.
 *
 * With `deployedCommit` it then records the commit the deploy runs (T-959: a pilot review must
 * name it), through a definer only the migrator may run; `null` clears it, so no review counts.
 *
 * With `deployEnv` it records which environment this database serves (T-969 condition 11), on every run,
 * so a staging database restored from a production snapshot says staging again; `null` clears it.
 *
 * It also throws when the journal has more migrations than the database applied afterwards:
 * drizzle silently skips a migration whose journal `when` is not later than the last applied one,
 * and a deploy must not go on as if that migration had run.
 */
export async function migrateAndReport(
  connectionString: string,
  auth?: PoolAuth,
  deployedCommit?: string | null,
  deployEnv?: DeployEnv | null,
): Promise<string[]> {
  const pool = createPool({
    connectionString,
    max: 1,
    applicationName: 'autopilot-migrator',
    auth,
  });
  try {
    const before = await appliedCount(pool);
    await runMigrations(pool);
    const after = await appliedCount(pool);
    const tags = journalTags();
    if (after < tags.length) throw new MigrationSkippedError(tags.length - after);
    if (deployedCommit !== undefined) await setDeployedCommit(pool, deployedCommit);
    if (deployEnv !== undefined) await setDeployEnv(pool, deployEnv);
    return tags.slice(before, after);
  } finally {
    await pool.end();
  }
}

export class MigrationSkippedError extends Error {
  constructor(readonly missing: number) {
    super(`${String(missing)} journal migration(s) were not applied (check their journal "when")`);
    this.name = 'MigrationSkippedError';
  }
}
