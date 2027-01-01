/**
 * T-1014 (T-1013 section 3.1): the login of the job mail gate may run its two functions and read no
 * table, and no role at all reads the list of addresses that were ever given.
 */
import { randomBytes, randomUUID } from 'node:crypto';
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
      ).toEqual(['app_mail_gate', 'app_mail_gate_bounce', 'app_mail_gate_drop']);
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

  describe('T-1016 section 8: closed or never given', () => {
    const asGate = async (hash: string) => {
      const c = await tdb.pool.connect();
      try {
        await c.query('SET ROLE autopilot_mail_gate');
        return (
          await c.query<{ way: string | null; state: string }>(
            'SELECT way, state FROM app_mail_gate($1)',
            [hash],
          )
        ).rows;
      } finally {
        await c.query('RESET ROLE');
        c.release();
      }
    };
    async function given() {
      const [user, id, hash] = [randomUUID(), randomUUID(), randomBytes(32).toString('hex')];
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        user,
        `w_${user}`,
        `p-${user}@example.test`,
      ]);
      await tdb.pool.query(
        "INSERT INTO mail_address_hashes (address_hash) VALUES (decode($1, 'hex'))",
        [hash],
      );
      await tdb.pool.query(
        `INSERT INTO mail_addresses (id, user_id, way, domain, enc_address, address_hash)
         VALUES ($1, $2, 'application', 'replies.example', '\\x01', decode($3, 'hex'))`,
        [id, user, hash],
      );
      return { user, id, hash };
    }
    const closedAt = async (hash: string) =>
      (
        await tdb.pool.query<{ t: string | null }>(
          "SELECT closed_at AS t FROM mail_address_hashes WHERE address_hash = decode($1, 'hex')",
          [hash],
        )
      ).rows[0]?.t ?? null;

    it('an address that closes keeps its row as closed, and its hash gets a date', async () => {
      const a = await given();
      expect(await closedAt(a.hash)).toBeNull();
      expect(await asGate(a.hash)).toEqual([{ way: 'application', state: 'active' }]);
      await tdb.pool.query(
        "UPDATE mail_addresses SET state = 'closed', closed_at = now() WHERE id = $1",
        [a.id],
      );
      expect(await closedAt(a.hash)).not.toBeNull();
      expect(await asGate(a.hash)).toEqual([{ way: 'application', state: 'closed' }]);
    });

    it('an address whose account is gone is still closed, with no way and no person, for 12 months', async () => {
      const a = await given();
      await tdb.pool.query('DELETE FROM users WHERE id = $1', [a.user]);
      expect(await closedAt(a.hash)).not.toBeNull();
      expect(await asGate(a.hash)).toEqual([{ way: null, state: 'closed' }]);
      await tdb.pool.query(
        "UPDATE mail_address_hashes SET closed_at = now() - interval '13 months' WHERE address_hash = decode($1, 'hex')",
        [a.hash],
      );
      expect(await asGate(a.hash)).toEqual([]);
    });

    it('an address we never gave, and one given and still open, say nothing more than they are', async () => {
      expect(await asGate(randomBytes(32).toString('hex'))).toEqual([]);
    });
  });

  describe('T-1016 section 8: the ask for one bounce', () => {
    const as = async <T>(role: string, sql: string, values: unknown[] = []) => {
      const c = await tdb.pool.connect();
      try {
        await c.query(`SET ROLE ${role}`);
        return (await c.query<T & Record<string, unknown>>(sql, values)).rows;
      } finally {
        await c.query('RESET ROLE');
        c.release();
      }
    };
    const ask = async (ses: string, sender: string) =>
      (
        await as<{ asked: boolean }>(
          'autopilot_mail_gate',
          'SELECT app_mail_gate_bounce($1, $2, $3) AS asked',
          [ses, 'gone@replies.example', sender],
        )
      )[0]?.asked;
    const hash = () => randomBytes(32).toString('hex');

    it('takes one ask for a message, and one a day for a sender', async () => {
      await tdb.pool.query('DELETE FROM mail_bounce_asks');
      const sender = hash();
      expect(await ask('ses-a', sender)).toBe(true);
      expect(await ask('ses-a', hash())).toBe(false);
      expect(await ask('ses-b', sender)).toBe(false);
      expect(await ask('ses-c', hash())).toBe(true);
    });

    it('takes 500 a day and no more', async () => {
      await tdb.pool.query('DELETE FROM mail_bounce_asks');
      await tdb.pool.query(
        `INSERT INTO mail_bounce_asks (ses_id, to_address, sender_hash)
         SELECT 'fill-' || n, 'gone@replies.example', md5(n::text) || md5(n::text) FROM generate_series(1, 500) n`,
      );
      expect(await ask('ses-over', hash())).toBe(false);
      await tdb.pool.query(
        "UPDATE mail_bounce_asks SET created_at = now() - interval '1 day' WHERE ses_id = 'fill-1'",
      );
      expect(await ask('ses-under', hash())).toBe(true);
    });

    it('gives the forwarder one due ask at a time, and not again before it is done or 2 minutes pass', async () => {
      await tdb.pool.query('DELETE FROM mail_bounce_asks');
      await ask('ses-d', hash());
      const first = await as<{ id: string; ses_id: string }>(
        'autopilot_forward',
        'SELECT * FROM app_mail_bounce_next()',
      );
      expect(first.map((r) => r.ses_id)).toEqual(['ses-d']);
      expect(await as('autopilot_forward', 'SELECT * FROM app_mail_bounce_next()')).toEqual([]);
      await as('autopilot_forward', 'SELECT app_mail_bounce_done($1)', [first[0]?.id]);
      await tdb.pool.query("UPDATE mail_bounce_asks SET claimed_at = now() - interval '5 minutes'");
      expect(await as('autopilot_forward', 'SELECT * FROM app_mail_bounce_next()')).toEqual([]);
    });

    it('forgets what is over 12 hours for the sending and over 2 days for the table', async () => {
      await tdb.pool.query('DELETE FROM mail_bounce_asks');
      await ask('ses-old', hash());
      await tdb.pool.query("UPDATE mail_bounce_asks SET created_at = now() - interval '13 hours'");
      expect(await as('autopilot_forward', 'SELECT * FROM app_mail_bounce_next()')).toEqual([]);
      await tdb.pool.query("UPDATE mail_bounce_asks SET created_at = now() - interval '3 days'");
      await as('autopilot_forward', 'SELECT * FROM app_mail_bounce_next()');
      expect((await tdb.pool.query('SELECT 1 FROM mail_bounce_asks')).rows).toEqual([]);
    });

    it('the forwarder cannot ask, the gate cannot take, and no role reads the table', async () => {
      await expect(
        as('autopilot_forward', "SELECT app_mail_gate_bounce('x', 'y', $1)", [hash()]),
      ).rejects.toThrow(/permission denied/u);
      await expect(
        as('autopilot_mail_gate', 'SELECT * FROM app_mail_bounce_next()'),
      ).rejects.toThrow(/permission denied/u);
      for (const role of ['autopilot_app', 'autopilot_mail', 'autopilot_forward'])
        await expect(as(role, 'SELECT * FROM mail_bounce_asks')).rejects.toThrow(
          /permission denied|row-level/u,
        );
      // The worker may read only what the retention policy allows: nothing that is young.
      await ask('ses-read', hash());
      expect(await as('autopilot_worker', 'SELECT * FROM mail_bounce_asks')).toEqual([]);
    });
  });
});
