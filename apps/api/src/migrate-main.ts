/**
 * Migration entry (T-702 section 7): `node dist/migrate.js`, run as a one-off ECS task before every
 * deploy. Reads DATABASE_URL, applies pending migrations, prints the names of those it applied (names
 * only), and exits 0 on success or 1 on any failure so the deploy stops before a service changes.
 * It ships in the api image so migrations always match the build they belong to.
 */
import { pathToFileURL } from 'node:url';
import { MigrationSkippedError, migrateAndReport } from '@autopilot/db';

export const EXIT_MIGRATION_FAILED = 1;
export const EXIT_MIGRATION_CONFIG = 78;

export async function runMigrate(
  env: Readonly<Record<string, string | undefined>>,
  write: (line: string) => void,
  migrate: (url: string) => Promise<string[]> = migrateAndReport,
): Promise<number> {
  const url = env['DATABASE_URL'];
  if (url === undefined || url === '') {
    write('autopilot-migrate: DATABASE_URL is required');
    return EXIT_MIGRATION_CONFIG;
  }
  try {
    const applied = await migrate(url);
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
