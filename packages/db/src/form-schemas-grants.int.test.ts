/**
 * T-728 follow-up: form_schemas rows are insert-only. The approval fingerprint (#500) keys on
 * form_schema_id, so a row that could be rewritten or deleted would change what an approval
 * covered. The worker role writes new rows (recordFormSchema inserts with ON CONFLICT DO NOTHING);
 * nothing needs to update or delete one, so no role below the owner may.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  asRole,
  createTestDatabase,
  DATABASE_URL,
  sqlState,
  type TestDatabase,
} from './__tests__/db.js';

const SCHEMA = JSON.stringify({ fields: [] });

describe.skipIf(DATABASE_URL === undefined)('form_schemas is insert-only', () => {
  let tdb: TestDatabase;
  beforeAll(async () => {
    tdb = await createTestDatabase();
    await tdb.pool.query(
      "INSERT INTO form_schemas (ats, signature, schema, source, version) VALUES ('greenhouse', 'seed', $1::jsonb, 'api', 1)",
      [SCHEMA],
    );
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('lets the worker insert and read, and refuses it UPDATE, DELETE and TRUNCATE', async () => {
    await asRole(tdb.pool, 'autopilot_worker', null, async (cl) => {
      expect(
        await sqlState(
          cl,
          "INSERT INTO form_schemas (ats, signature, schema, source, version) VALUES ('greenhouse', 'w1', $1::jsonb, 'dom', 1) ON CONFLICT (ats, signature, version) DO NOTHING",
          [SCHEMA],
        ),
      ).toBeNull();
      expect(await sqlState(cl, 'SELECT id FROM form_schemas')).toBeNull();
      expect(await sqlState(cl, "UPDATE form_schemas SET source = 'dom'")).toBe('42501');
      expect(await sqlState(cl, 'DELETE FROM form_schemas')).toBe('42501');
      expect(await sqlState(cl, 'TRUNCATE form_schemas')).toBe('42501');
    });
  });

  it('leaves the other roles read-only', async () => {
    for (const role of ['autopilot_app', 'autopilot_analytics'] as const) {
      await asRole(tdb.pool, role, null, async (cl) => {
        expect(await sqlState(cl, 'SELECT id FROM form_schemas'), role).toBeNull();
        expect(
          await sqlState(
            cl,
            "INSERT INTO form_schemas (ats, signature, schema, source, version) VALUES ('greenhouse', 'x', '{}'::jsonb, 'api', 1)",
          ),
          role,
        ).toBe('42501');
        expect(await sqlState(cl, "UPDATE form_schemas SET source = 'dom'"), role).toBe('42501');
        expect(await sqlState(cl, 'DELETE FROM form_schemas'), role).toBe('42501');
      });
    }
  });

  it('grants no role but the owner UPDATE, DELETE or TRUNCATE on it', async () => {
    const rows = await tdb.pool.query<{ grantee: string; privilege_type: string }>(
      `SELECT grantee::text, privilege_type FROM information_schema.role_table_grants
        WHERE table_schema = 'public' AND table_name = 'form_schemas'
          AND privilege_type IN ('UPDATE', 'DELETE', 'TRUNCATE')
          AND grantee NOT IN (SELECT tableowner FROM pg_tables WHERE tablename = 'form_schemas')
        ORDER BY 1, 2`,
    );
    expect(rows.rows).toEqual([]);
  });
});
