/**
 * One-time database bootstrap on RDS (T-702 part 2): `pnpm ops:db-bootstrap`, run by an operator with
 * DATABASE_URL set to the RDS master user (the secret RDS manages). It creates the migrator's IAM login
 * and hands it what the migrations need; everything else (service logins, grants) the migrations
 * create. Safe to run again. See docs/runbooks/db-iam.md.
 *
 * The migrator login owns what it creates, so objects the migrations make belong to it, not to the
 * autopilot_migrator group role: every migration must GRANT explicitly (they already do).
 */
import { readFileSync } from 'node:fs';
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
    // rds_iam turns the password off for the login. ADMIN OPTION lets migration 0053 grant it to the
    // service logins: on PG16 CREATEROLE alone cannot grant a role it has no admin right on.
    `GRANT rds_iam TO ${MIGRATOR_LOGIN} WITH ADMIN OPTION`,
    `GRANT CREATE ON DATABASE ${db} TO autopilot_migrator`,
    `GRANT USAGE, CREATE ON SCHEMA public TO autopilot_migrator`,
  ];
}

export async function bootstrap(db: string, run: (sql: string) => Promise<unknown>): Promise<void> {
  for (const sql of bootstrapStatements(db)) await run(sql);
}

if (process.argv[1]?.endsWith('db-bootstrap.ts') === true) {
  const url = process.env['DATABASE_URL'];
  if (url === undefined || url === '') {
    process.stderr.write('db-bootstrap: DATABASE_URL (the RDS master) is required\n');
    process.exit(78);
  }
  // Node's default trust store lacks the RDS CA: verify against the bundle in the repo.
  const ca = readFileSync(
    process.env['DB_SSL_CA_FILE'] ?? 'deploy/certs/rds-global-bundle.pem',
    'utf8',
  );
  const client = new pg.Client({ connectionString: url, ssl: { ca, rejectUnauthorized: true } });
  await client.connect();
  try {
    const { rows } = await client.query<{ db: string }>('SELECT current_database() AS db');
    await bootstrap(rows[0]?.db ?? '', (sql) => client.query(sql));
    process.stdout.write('db-bootstrap: ok\n');
  } finally {
    await client.end();
  }
}
