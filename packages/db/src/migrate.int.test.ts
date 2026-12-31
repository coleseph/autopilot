/**
 * T-702 review: the deploy's migrate step names exactly what it applied, and refuses to go on when
 * drizzle silently skipped a journal migration (its `when` was not later than the last applied one).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateAndReport, MigrationSkippedError } from './migrate.js';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('migrateAndReport (T-702)', () => {
  let tdb: TestDatabase;
  let url = '';
  beforeAll(async () => {
    tdb = await createTestDatabase(); // already fully migrated
    url = new URL(`/${tdb.name}`, DATABASE_URL).href;
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('applies nothing and reports nothing on a migrated database', async () => {
    expect(await migrateAndReport(url)).toEqual([]);
  });

  it('T-969 AC 5: every run records the environment again, and none clears it', async () => {
    const env = async () =>
      (await tdb.pool.query<{ e: string }>('SELECT app_deploy_env() AS e')).rows[0]?.e;
    expect(await env()).toBe('unknown');
    await migrateAndReport(url, undefined, null, 'prod');
    expect(await env()).toBe('prod');
    // A staging database restored from a production snapshot.
    await migrateAndReport(url, undefined, null, 'staging');
    expect(await env()).toBe('staging');
    await migrateAndReport(url, undefined, null, null);
    expect(await env()).toBe('unknown');
  });

  it('fails loudly when a journal migration was skipped', async () => {
    // Forget the second-to-last migration only: its `when` is now older than the last applied one,
    // which is exactly the case drizzle skips without an error.
    await tdb.pool.query(
      `DELETE FROM drizzle.__drizzle_migrations
        WHERE id = (SELECT id FROM drizzle.__drizzle_migrations ORDER BY id DESC OFFSET 1 LIMIT 1)`,
    );
    await expect(migrateAndReport(url)).rejects.toBeInstanceOf(MigrationSkippedError);
  });
});
