/**
 * One-time database bootstrap on RDS (T-702 part 2): `pnpm ops:db-bootstrap`, run by an operator with
 * DATABASE_URL set to the RDS master user (the secret RDS manages). It creates the migrator's IAM login
 * and hands it what the migrations need; everything else (service logins, grants) the migrations
 * create. Safe to run again. See docs/runbooks/db-iam.md.
 *
 * The migrator login owns what it creates, so objects the migrations make belong to it, not to the
 * autopilot_migrator group role: every migration must GRANT explicitly (they already do).
 */
import pg from 'pg';

export const MIGRATOR_LOGIN = 'autopilot_migrator_login';

/** The statements, in order. `db` is the database name the services use. */
export function bootstrapStatements(db: string): string[] {
  if (!/^[a-z_][a-z0-9_]{0,62}$/u.test(db))
    throw new Error('database name is not a plain identifier');
  return [
    `DO $$ BEGIN
       IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_migrator') THEN
         CREATE ROLE autopilot_migrator NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
       END IF;
       IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${MIGRATOR_LOGIN}') THEN
         CREATE ROLE ${MIGRATOR_LOGIN} LOGIN NOSUPERUSER NOCREATEDB CREATEROLE NOBYPASSRLS INHERIT IN ROLE autopilot_migrator;
       END IF;
     END $$`,
    // The extensions need rds_superuser, which the migrator must never hold: the master creates them
    // here, and the migrations' CREATE EXTENSION IF NOT EXISTS become no-ops.
    'CREATE EXTENSION IF NOT EXISTS vector',
    'CREATE EXTENSION IF NOT EXISTS pg_trgm',
    // A database made before pgvector 0.8 is brought up to the installed version (T-831's search
    // needs 0.8.0). Only the extension's owner may do this, so it cannot be a migration's job.
    'ALTER EXTENSION vector UPDATE',
    // rds_iam turns the password off for the login. ADMIN OPTION lets migration 0057 grant it to the
    // service logins: on PG16 CREATEROLE alone cannot grant a role it has no admin right on.
    `GRANT rds_iam TO ${MIGRATOR_LOGIN} WITH ADMIN OPTION`,
    `GRANT CREATE ON DATABASE ${db} TO autopilot_migrator`,
    `GRANT USAGE, CREATE ON SCHEMA public TO autopilot_migrator`,
  ];
}

/** Connects as the RDS master, verifying TLS against `ca`, and runs the bootstrap. */
export async function bootstrapDatabase(connectionString: string, ca: string): Promise<void> {
  const client = new pg.Client({ connectionString, ssl: { ca, rejectUnauthorized: true } });
  await client.connect();
  try {
    const { rows } = await client.query<{ db: string }>('SELECT current_database() AS db');
    await bootstrap(rows[0]?.db ?? '', (sql) => client.query(sql));
  } finally {
    await client.end();
  }
}

export async function bootstrap(db: string, run: (sql: string) => Promise<unknown>): Promise<void> {
  for (const sql of bootstrapStatements(db)) await run(sql);
}
