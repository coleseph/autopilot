/**
 * T-512 part 2c-1: the break-glass database role reads only what the classification comments allow, across
 * users, and can write nothing (docs/design/T-512.md section 6). Real Postgres.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DATABASE_URL,
  asRole,
  createTestDatabase,
  sqlState,
  type TestDatabase,
} from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('break-glass role (database)', () => {
  let tdb: TestDatabase;
  const userA = randomUUID();
  const userB = randomUUID();

  beforeAll(async () => {
    tdb = await createTestDatabase();
    for (const [id, n] of [
      [userA, 'a'],
      [userB, 'b'],
    ] as const)
      await tdb.pool.query(
        'INSERT INTO users (id, workos_user_id, email, legal_name, phone) VALUES ($1,$2,$3,$4,$5)',
        [id, `w_${n}`, `${n}@x.test`, `Legal ${n}`, `555-000${n}`],
      );
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('is a read-only role that cannot bypass row security and logs every statement', async () => {
    const r = await tdb.pool.query<{
      rolsuper: boolean;
      rolbypassrls: boolean;
      rolcanlogin: boolean;
      rolconfig: string[];
    }>(
      "SELECT rolsuper, rolbypassrls, rolcanlogin, rolconfig FROM pg_roles WHERE rolname = 'autopilot_breakglass'",
    );
    const role = r.rows[0];
    expect(role).toMatchObject({ rolsuper: false, rolbypassrls: false, rolcanlogin: false });
    expect(role?.rolconfig).toEqual(
      expect.arrayContaining([
        'default_transaction_read_only=on',
        'pgaudit.log=read,write,ddl,role',
        'statement_timeout=60s',
      ]),
    );
  });

  it('reads allowed columns for every user, so an incident can be investigated', async () => {
    const rows = await asRole(tdb.pool, 'autopilot_breakglass', null, (c) =>
      c.query('SELECT id, status FROM users ORDER BY id'),
    );
    expect(rows.rowCount).toBe(2);
  });

  it('refuses table-wide reads and any column that is S3, encrypted, hashed, a credential or never-to-a-model', async () => {
    await asRole(tdb.pool, 'autopilot_breakglass', null, async (c) => {
      expect(await sqlState(c, 'SELECT * FROM users')).toBe('42501');
      expect(await sqlState(c, 'SELECT email FROM users')).toBe('42501');
      expect(await sqlState(c, 'SELECT legal_name FROM users')).toBe('42501');
    });
  });

  it('grants exactly the columns the comments allow, and no write anywhere', async () => {
    const wrong = await tdb.pool.query<{ t: string; c: string; why: string }>(`
      WITH grants AS (
        SELECT table_name AS t, column_name AS c, privilege_type AS p
        FROM information_schema.column_privileges
        WHERE grantee = 'autopilot_breakglass' AND table_schema = 'public'
      )
      SELECT g.t, g.c, CASE WHEN g.p <> 'SELECT' THEN 'not select' ELSE 'class ' || col_description((quote_ident(g.t))::regclass, a.attnum) END AS why
      FROM grants g
      JOIN pg_attribute a ON a.attrelid = (quote_ident(g.t))::regclass AND a.attname = g.c
      WHERE g.p <> 'SELECT' OR col_description((quote_ident(g.t))::regclass, a.attnum) !~ '^class=S[012] flags=[FUP]*$'
    `);
    expect(wrong.rows).toEqual([]);
    const tables = await tdb.pool.query<{ n: number }>(
      "SELECT count(DISTINCT table_name)::int AS n FROM information_schema.column_privileges WHERE grantee = 'autopilot_breakglass' AND table_schema = 'public'",
    );
    expect(tables.rows[0]?.n).toBeGreaterThan(30);
    const tablePrivs = await tdb.pool.query(
      "SELECT 1 FROM information_schema.table_privileges WHERE grantee = 'autopilot_breakglass' AND table_schema = 'public' AND privilege_type <> 'SELECT'",
    );
    expect(tablePrivs.rowCount).toBe(0);
  });

  it('cannot insert, update or delete, even with the read-only default switched off', async () => {
    await asRole(tdb.pool, 'autopilot_breakglass', null, async (c) => {
      await c.query('SET LOCAL transaction_read_only = off');
      expect(await sqlState(c, "UPDATE users SET status = 'x'")).toBe('42501');
      expect(await sqlState(c, 'DELETE FROM users')).toBe('42501');
      expect(await sqlState(c, "INSERT INTO users (workos_user_id, email) VALUES ('w','e')")).toBe(
        '42501',
      );
    });
  });

  it('is idempotent, and a table created later is invisible until covered again', async () => {
    await tdb.pool.query('CREATE TABLE zz_later (id uuid PRIMARY KEY, note text)');
    await tdb.pool.query("COMMENT ON TABLE zz_later IS 'owner=user item=T-000'");
    await tdb.pool.query("COMMENT ON COLUMN zz_later.id IS 'class=S1 flags='");
    await tdb.pool.query("COMMENT ON COLUMN zz_later.note IS 'class=S3 flags=EN'");
    await asRole(tdb.pool, 'autopilot_breakglass', null, async (c) => {
      expect(await sqlState(c, 'SELECT id FROM zz_later')).toBe('42501');
    });
    await tdb.pool.query('SELECT app_breakglass_cover()');
    await tdb.pool.query('SELECT app_breakglass_cover()');
    await asRole(tdb.pool, 'autopilot_breakglass', null, async (c) => {
      expect(await sqlState(c, 'SELECT id FROM zz_later')).toBeNull();
      expect(await sqlState(c, 'SELECT note FROM zz_later')).toBe('42501');
    });
  });

  it('cannot call the support, staff or gate-opening functions', async () => {
    await asRole(tdb.pool, 'autopilot_breakglass', null, async (c) => {
      expect(await sqlState(c, "SELECT staff_lookup('x')")).toBe('42501');
      expect(await sqlState(c, 'SELECT support_list_grants()')).toBe('42501');
      expect(await sqlState(c, 'SELECT app_breakglass_cover()')).toBe('42501');
    });
  });
});
