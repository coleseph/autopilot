/**
 * T-1014 (T-1013 section 3.1): the login of the job mail gate may run its two functions and read no
 * table, and no role at all reads the list of addresses that were ever given.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';

const ROLES = ['autopilot_mail_gate', 'autopilot_mail_gate_login'];

describe.skipIf(DATABASE_URL === undefined)('the mail gate role (T-1014)', () => {
  let tdb: TestDatabase;
  beforeAll(async () => {
    tdb = await createTestDatabase();
  });
  afterAll(async () => {
    await tdb.drop();
  });
  const names = async (sql: string, values: unknown[] = []) =>
    (await tdb.pool.query<{ n: string }>(sql, values)).rows.map((r) => r.n);

  it('T-1014 AC 8: holds nothing on any table, view or sequence', async () => {
    for (const role of ROLES)
      expect(
        await names(
          `SELECT c.relname AS n FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace
            WHERE s.nspname = 'public'
              AND ((c.relkind IN ('r','p','v','m','f')
                    AND (has_table_privilege($1, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
                         OR has_any_column_privilege($1, c.oid, 'SELECT, INSERT, UPDATE')))
                OR (c.relkind = 'S' AND has_sequence_privilege($1, c.oid, 'USAGE, SELECT, UPDATE')))`,
          [role],
        ),
      ).toEqual([]);
  });

  it('T-1014 AC 8: may run its two functions and no other definer', async () => {
    for (const role of ROLES)
      expect(
        await names(
          `SELECT p.proname AS n FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace
            WHERE s.nspname = 'public' AND p.prosecdef
              AND has_function_privilege($1, p.oid, 'EXECUTE') ORDER BY 1`,
          [role],
        ),
      ).toEqual(['app_mail_gate', 'app_mail_gate_drop']);
    // And nobody else may ask the gate's questions.
    expect(
      await names(
        `SELECT DISTINCT r.rolname AS n FROM pg_roles r, pg_proc p
          WHERE p.proname IN ('app_mail_gate', 'app_mail_gate_drop') AND NOT r.rolsuper
            AND r.rolname LIKE 'autopilot\\_%' AND has_function_privilege(r.oid, p.oid, 'EXECUTE')
          ORDER BY 1`,
      ),
    ).toEqual(['autopilot_mail_gate', 'autopilot_mail_gate_login', 'autopilot_migrator']);
  });

  it('T-1014: only the functions of the gate reach the list of addresses ever given', async () => {
    expect(
      await names(
        `SELECT r.rolname AS n FROM pg_roles r
          WHERE NOT r.rolsuper AND r.rolname LIKE 'autopilot\\_%'
            AND has_any_column_privilege(r.oid, 'public.mail_address_hashes', 'SELECT, INSERT, UPDATE')
          ORDER BY 1`,
      ),
    ).toEqual(['autopilot_migrator']);
  });

  it('T-1014: an address is claimed for a signed-in user only, and a hash is a hash', async () => {
    const c = await tdb.pool.connect();
    try {
      await c.query('SET ROLE autopilot_app');
      await expect(
        c.query(
          "SELECT app_mail_address_claim(uuid_generate_v7(), 'application', 'x.test', '\\x01', $1, NULL)",
          ['ab'.repeat(32)],
        ),
      ).rejects.toThrow(/signed-in/u);
      await c.query('SET ROLE autopilot_mail_gate');
      await expect(c.query('SELECT * FROM app_mail_gate($1)', ['x'])).rejects.toThrow(/64 hex/u);
    } finally {
      await c.query('RESET ROLE');
      c.release();
    }
  });
});
