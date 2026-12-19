/**
 * T-210 design 6 test 7: a database restored from a snapshot taken before a deletion brings the
 * account back; the re-apply script deletes it again, keeps everyone else, and is idempotent.
 */
import { createDataAccess, createWrappedKeyStore, type DataAccess } from '@autopilot/db';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runAccountDeletion } from './deletion.js';
import { reapplyCompletedDeletions } from './reapply.js';

describe.skipIf(DATABASE_URL === undefined)('post-restore deletion re-apply (T-210)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const a = randomUUID();
  const b = randomUUID();
  const q = (text: string, params: unknown[] = []) => tdb.pool.query(text, params);

  const seedUser = async (id: string) => {
    await q(
      `INSERT INTO users (id, workos_user_id, email, wrapped_dek) VALUES ($1,$2,$3, decode('aa','hex'))`,
      [id, `wos_${id}`, `${id}@example.test`],
    );
    await q(`INSERT INTO notifications (user_id, channel, kind) VALUES ($1,'email','x')`, [id]);
  };
  const count = async (sql: string, id: string) =>
    ((await q(sql, [id])).rows[0] as { n: number }).n;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = createDataAccess({
      connectionString: new URL(`/${tdb.name}`, DATABASE_URL).href,
      max: 4,
    });
    for (const id of [a, b]) await seedUser(id);
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('deletes a restored account again and leaves other users alone', async () => {
    const store = createWrappedKeyStore(data);
    const keyring = { shred: (id: string) => store.destroy(id) };
    const req = await q(
      `INSERT INTO deletion_requests (user_id, requested_at, scheduled_for, status)
       VALUES ($1, now(), (now() - interval '1 minute')::text, 'scheduled') RETURNING id`,
      [a],
    );
    const requestId = (req.rows[0] as { id: string }).id;
    await runAccountDeletion(
      { data, keyring, objects: { deleteByPrefix: () => Promise.resolve(0) }, hooks: [] },
      a,
      requestId,
    );
    expect(await count('SELECT count(*)::int AS n FROM users WHERE id = $1', a)).toBe(0);

    // The restore: the snapshot predates the deletion, so A and A's rows are back.
    await seedUser(a);
    expect(await count('SELECT count(*)::int AS n FROM notifications WHERE user_id = $1', a)).toBe(
      1,
    );

    const first = await reapplyCompletedDeletions({ data, keyring });
    expect(first).toEqual({ checked: 1, redeleted: [a] });
    expect(await count('SELECT count(*)::int AS n FROM users WHERE id = $1', a)).toBe(0);
    expect(await count('SELECT count(*)::int AS n FROM notifications WHERE user_id = $1', a)).toBe(
      0,
    );
    expect(await count('SELECT count(*)::int AS n FROM users WHERE id = $1', b)).toBe(1);
    const audit = await q(
      "SELECT action, user_id FROM audit_events WHERE target_id = $1 AND action = 'data.delete'",
      [a],
    );
    expect(audit.rows).toEqual([{ action: 'data.delete', user_id: null }]);

    expect(await reapplyCompletedDeletions({ data, keyring })).toEqual({
      checked: 1,
      redeleted: [],
    });
  });
});
