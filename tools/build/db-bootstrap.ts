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
    // rds_iam turns the password off for this login: it can only connect with an IAM token.
    `GRANT rds_iam TO ${MIGRATOR_LOGIN}`,
    `GRANT CREATE ON DATABASE ${db} TO autopilot_migrator`,
    `GRANT USAGE, CREATE ON SCHEMA public TO autopilot_migrator`,
    // pgvector and pgcrypto are created by the first migration; RDS lets rds_superuser members do it,
    // so the migrator needs that membership for the first run only (see the runbook to revoke it).
    `GRANT rds_superuser TO ${MIGRATOR_LOGIN}`,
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
  const client = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: true } });
  await client.connect();
  try {
    const { rows } = await client.query<{ db: string }>('SELECT current_database() AS db');
    await bootstrap(rows[0]?.db ?? '', (sql) => client.query(sql));
    process.stdout.write('db-bootstrap: ok\n');
  } finally {
    await client.end();
  }
}
