/**
 * T-815: the Postgres side of the compatibility check. Applies a migrations folder to a throwaway
 * database the way drizzle's migrator does (one transaction per migration file, statements split
 * on the breakpoint marker) and reads the catalog rows from catalog.sql. It does not import
 * packages/db, so it can read the folder of an OLD checkout whatever its code looks like.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { catalogOf, migrationFiles, type Catalog, type CatalogRow } from './compat.ts';

const CATALOG_SQL = readFileSync(new URL('./catalog.sql', import.meta.url), 'utf8');

export function withDatabase(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.href;
}

export async function readCatalog(pool: pg.Pool): Promise<Catalog> {
  const r = await pool.query<CatalogRow>(CATALOG_SQL);
  return catalogOf(r.rows);
}

/** Apply every migration of `folder`, in journal order, to the database behind `pool`. */
export async function applyFolder(pool: pg.Pool, folder: string): Promise<void> {
  for (const file of migrationFiles(folder)) {
    const statements = readFileSync(join(folder, file), 'utf8')
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter((s) => s !== '');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const s of statements) await client.query(s);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw new Error(`${file}: ${err instanceof Error ? err.message : String(err)}`, {
        cause: err,
      });
    } finally {
      client.release();
    }
  }
}

/** Create a scratch database on the server behind `adminUrl` and hand it to `fn`; always drops it. */
export async function withScratchDatabase<T>(
  adminUrl: string,
  fn: (pool: pg.Pool, name: string) => Promise<T>,
  options: { template?: string } = {},
): Promise<T> {
  const name = `compat_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(
      `CREATE DATABASE ${name}${options.template === undefined ? '' : ` TEMPLATE ${options.template}`}`,
    );
  } finally {
    await admin.end();
  }
  const pool = new pg.Pool({ connectionString: withDatabase(adminUrl, name), max: 2 });
  try {
    return await fn(pool, name);
  } finally {
    await pool.end();
    const c = new pg.Client({ connectionString: adminUrl });
    await c.connect();
    await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await c.end();
  }
}

/** Dropping roles is for a CI service container only: CI=true and a server on this machine. */
export function assertThrowawayServer(
  adminUrl: string,
  env: Readonly<Record<string, string | undefined>>,
): void {
  const host = new URL(adminUrl).hostname;
  if (env['CI'] !== 'true' || !['localhost', '127.0.0.1', '[::1]', '::1'].includes(host)) {
    throw new Error(
      `refusing to drop roles: this needs CI=true and a server on localhost (got host "${host}")`,
    );
  }
}

/**
 * Roles and their memberships belong to the server, not to a database, so the second folder
 * migrated on a server would inherit the first one's roles and grants. CI calls this between
 * folders on its throwaway server (COMPAT_RESET_ROLES=1); every scratch database is gone by then.
 */
export async function dropAutopilotRoles(adminUrl: string): Promise<void> {
  assertThrowawayServer(adminUrl, process.env);
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    const roles = await admin.query<{ rolname: string }>(
      "SELECT rolname FROM pg_roles WHERE rolname LIKE 'autopilot\\_%' ORDER BY rolname",
    );
    for (const r of roles.rows) await admin.query(`DROP ROLE IF EXISTS "${r.rolname}"`);
  } finally {
    await admin.end();
  }
}

/** The catalog of a database migrated from empty with the folder's migrations. */
export async function catalogOfFolder(adminUrl: string, folder: string): Promise<Catalog> {
  if (process.env['COMPAT_RESET_ROLES'] === '1') await dropAutopilotRoles(adminUrl);
  return withScratchDatabase(adminUrl, async (pool) => {
    await applyFolder(pool, folder);
    return readCatalog(pool);
  });
}
