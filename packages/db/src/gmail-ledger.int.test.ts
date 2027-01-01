/**
 * T-1018: Google's limit of 100 users is for the whole life of the project, so the limit counts everyone
 * who ever connected (gmail_connect_ledger), not only the connections that exist now.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asRole, createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('Gmail lifetime limit (T-1018)', () => {
  let db: TestDatabase;
  const alice = randomUUID();
  const bob = randomUUID();

  const connect = async (user: string, email: string): Promise<string> => {
    const id = randomUUID();
    await db.pool.query(
      `INSERT INTO gmail_connections (id, user_id, email, status, mode, history_cursor)
       VALUES ($1, $2, $3, 'active', 'dry_run', '1')`,
      [id, user, email],
    );
    return id;
  };
  /** As the worker login does it: one committed transaction under the worker's role. */
  const admit = async (id: string, cap: number): Promise<boolean | undefined> => {
    const c = await db.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE autopilot_worker');
      const r = await c.query<{ ok: boolean }>('SELECT app_gmail_ledger_admit($1, $2) AS ok', [
        id,
        cap,
      ]);
      await c.query('COMMIT');
      return r.rows[0]?.ok;
    } finally {
      c.release();
    }
  };

  beforeAll(async () => {
    db = await createTestDatabase();
    for (const [i, id] of [alice, bob].entries())
      await db.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_ledger_${String(i)}`,
        `${String(i)}@ledger.test`,
      ]);
  });
  afterAll(async () => {
    await db.drop();
  });

  it('T-1018 AC 3: a person who connected and left still counts toward the limit', async () => {
    const first = randomUUID();
    expect(await admit(first, 2)).toBe(true);
    await connect(alice, 'alice@gmail.test');
    // The connection that exists now is entered too: two places used, none free at a limit of 2.
    expect(await admit(randomUUID(), 2)).toBe(false);
    // Alice leaves: her row in gmail_connections goes, her place in the ledger stays.
    await db.pool.query('DELETE FROM gmail_connections WHERE user_id = $1', [alice]);
    const live = await db.pool.query('SELECT 1 FROM gmail_connections');
    expect(live.rowCount).toBe(0);
    expect(await admit(randomUUID(), 2)).toBe(false);
    expect(await admit(randomUUID(), 3)).toBe(true);
  });

  it('T-1018 AC 3: a connection made before the ledger existed is entered on the first check', async () => {
    const id = await connect(bob, 'bob@gmail.test');
    await admit(randomUUID(), 100);
    const row = await db.pool.query('SELECT 1 FROM gmail_connect_ledger WHERE connection_id = $1', [
      id,
    ]);
    expect(row.rowCount).toBe(1);
  });

  it('T-1018 AC 3: the app roles cannot read or write the ledger directly', async () => {
    for (const role of ['autopilot_app', 'autopilot_worker'] as const)
      await asRole(db.pool, role, null, async (c) => {
        await expect(c.query('SELECT * FROM gmail_connect_ledger')).rejects.toMatchObject({
          code: '42501',
        });
      });
  });
});
