/**
 * Migration entry (T-702 section 7): `node dist/migrate.js`, run as a one-off ECS task before every
 * deploy. Reads DATABASE_URL, applies pending migrations, initialises the DBOS schema, prints the names of those it applied (names
 * only), and exits 0 on success or 1 on any failure so the deploy stops before a service changes.
 * It ships in the api image so migrations always match the build they belong to.
 */
import { pathToFileURL } from 'node:url';
import { DBOS } from '@dbos-inc/dbos-sdk';
import {
  DEFAULT_RDS_CA_FILE,
  MigrationSkippedError,
  iamConnectionString,
  migrateAndReport,
  poolAuthFromEnv,
  type PoolAuth,
} from '@autopilot/db';

/** The group role both worker logins inherit; DBOS grants it use of the `dbos` schema it creates. */
export const DBOS_APPLICATION_ROLE = 'autopilot_worker';

/**
 * Creates or upgrades the DBOS system schema once, here, so no service has to. Two worker services
 * starting against an empty schema both ran the DDL and deadlocked (T-702 part 2); deployed workers
 * launch with `runMigrations: false` and only verify it.
 */
export async function migrateDbosSchema(
  url: string,
  caFile: string,
  auth?: PoolAuth,
  migrate: typeof DBOS.migrate = (u, o) => DBOS.migrate(u, o),
): Promise<void> {
  if (auth === undefined) return migrate(url, { applicationRole: DBOS_APPLICATION_ROLE });
  // DBOS takes only a URL, and its logger or a driver error may echo it. So the URL carries no secret:
  // the token goes in PGPASSWORD (read by the driver, never printed) for the duration of the call, and
  // the CA file is named in the URL (a path, not a secret).
  const withToken = new URL(await iamConnectionString(url, auth, caFile));
  const token = withToken.password;
  withToken.password = '';
  const previous = process.env['PGPASSWORD'];
  process.env['PGPASSWORD'] = token;
  try {
    await migrate(withToken.href, { applicationRole: DBOS_APPLICATION_ROLE });
  } finally {
    if (previous === undefined) delete process.env['PGPASSWORD'];
    else process.env['PGPASSWORD'] = previous;
  }
}

export const EXIT_MIGRATION_FAILED = 1;
export const EXIT_MIGRATION_CONFIG = 78;

export async function runMigrate(
  env: Readonly<Record<string, string | undefined>>,
  write: (line: string) => void,
  migrate: (url: string, auth?: PoolAuth) => Promise<string[]> = migrateAndReport,
  dbos: (url: string, caFile: string, auth?: PoolAuth) => Promise<void> = migrateDbosSchema,
): Promise<number> {
  const url = env['DATABASE_URL'];
  if (url === undefined || url === '') {
    write('autopilot-migrate: DATABASE_URL is required');
    return EXIT_MIGRATION_CONFIG;
  }
  try {
    const auth = poolAuthFromEnv(env);
    const applied = await migrate(url, auth);
    await dbos(url, env['DB_SSL_CA_FILE'] ?? DEFAULT_RDS_CA_FILE, auth);
    for (const tag of applied) write(`applied ${tag}`);
    write(`autopilot-migrate: ok (${String(applied.length)} applied)`);
    return 0;
  } catch (err) {
    // The class and message may name a table or constraint but never carry row data.
    // MigrationSkippedError's message is a count and a hint; any other message could name a value.
    write(
      err instanceof MigrationSkippedError
        ? `autopilot-migrate: failed: ${err.message}`
        : `autopilot-migrate: failed: ${err instanceof Error ? err.name : 'error'}`,
    );
    return EXIT_MIGRATION_FAILED;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runMigrate(process.env, (l) => process.stdout.write(`${l}\n`));
}
