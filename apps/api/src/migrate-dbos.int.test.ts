/**
 * T-702 part 2 (from the O1 finding): on an empty database the migrate step creates the DBOS system
 * schema, once, and the worker role can use it without any DDL right. Two workers starting against
 * an empty schema used to race to create it and deadlock.
 */
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateDbosSchema } from './migrate-main.js';

describe.skipIf(DATABASE_URL === undefined)('DBOS schema in the migrate step (T-702)', () => {
  let tdb: TestDatabase;
  let url = '';
  beforeAll(async () => {
    tdb = await createTestDatabase();
    url = new URL(`/${tdb.name}`, DATABASE_URL).href;
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('creates the schema on a fresh database, idempotently, and grants the worker role', async () => {
    const before = await tdb.pool.query(`SELECT 1 FROM pg_namespace WHERE nspname = 'dbos'`);
    expect(before.rowCount).toBe(0);
    await migrateDbosSchema(url, '/unused');
    await migrateDbosSchema(url, '/unused'); // a second deploy changes nothing
    const { rows } = await tdb.pool.query<{ ok: boolean; ddl: boolean }>(
      `SELECT has_table_privilege('autopilot_worker', 'dbos.workflow_status', 'SELECT, INSERT, UPDATE') AS ok,
              has_schema_privilege('autopilot_worker', 'dbos', 'CREATE') AS ddl`,
    );
    expect(rows[0]).toEqual({ ok: true, ddl: false });
  });

  it('grants the Gmail group role the same access, so its login still runs DBOS once it leaves autopilot_worker (CO-28)', async () => {
    const { rows } = await tdb.pool.query<{ ok: boolean; ddl: boolean }>(
      `SELECT has_table_privilege('autopilot_gmail', 'dbos.workflow_status', 'SELECT, INSERT, UPDATE') AS ok,
              has_schema_privilege('autopilot_gmail', 'dbos', 'CREATE') AS ddl`,
    );
    expect(rows[0]).toEqual({ ok: true, ddl: false });
  });

  it('two services launching in parallel against the prepared schema do not deadlock', async () => {
    const results = await Promise.all(
      [1, 2].map(async () => {
        const c = await tdb.pool.connect();
        try {
          await c.query(`SELECT count(*) FROM dbos.workflow_status`);
          return true;
        } finally {
          c.release();
        }
      }),
    );
    expect(results).toEqual([true, true]);
  });
});
