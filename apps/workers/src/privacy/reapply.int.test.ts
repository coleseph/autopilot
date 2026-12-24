/**
 * T-210 design 6 test 7: a database restored from a snapshot taken before a deletion brings the
 * account back; the re-apply script deletes it again, keeps everyone else, and is idempotent.
 * The real ordering (the snapshot predates the completion, so the restored database still says
 * `scheduled`) is caught only through the deletion ledger, which lives outside the database.
 */
import { createWrappedKeyStore, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runAccountDeletion } from './deletion.js';
import { createMemoryDeletionLedger } from './ledger.js';
import { reapplyCompletedDeletions } from './reapply.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
describe.skipIf(DATABASE_URL === undefined)('post-restore deletion re-apply (T-210)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const a = randomUUID();
  const b = randomUUID();
  const c = randomUUID();
  const d = randomUUID();
  const e = randomUUID();
  const ledger = createMemoryDeletionLedger();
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
    data = await loginDataAccess(tdb, 'privacy', { max: 4 });
    for (const id of [a, b, c, d, e]) await seedUser(id);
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
      { data, keyring, objects: { deleteByPrefix: () => Promise.resolve(0) }, hooks: [], ledger },
      a,
      requestId,
    );
    expect(await count('SELECT count(*)::int AS n FROM users WHERE id = $1', a)).toBe(0);

    // The restore: the snapshot predates the deletion, so A and A's rows are back.
    await seedUser(a);
    expect(await count('SELECT count(*)::int AS n FROM notifications WHERE user_id = $1', a)).toBe(
      1,
    );

    // Without the ledger: the restored database's own completed row is enough in this ordering.
    const first = await reapplyCompletedDeletions({ data, keyring });
    expect(first).toMatchObject({ checked: 1, redeleted: [a], rescheduled: [] });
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

    expect(await reapplyCompletedDeletions({ data, keyring })).toMatchObject({
      checked: 1,
      redeleted: [],
    });
  });
  it('re-deletes from the ledger when the snapshot predates the completion', async () => {
    const store = createWrappedKeyStore(data);
    const keyring = { shred: (id: string) => store.destroy(id) };
    const deps = {
      data,
      keyring,
      objects: { deleteByPrefix: () => Promise.resolve(0) },
      hooks: [],
      ledger,
    };
    const schedule = async (userId: string, status = 'scheduled') =>
      (
        (
          await q(
            `INSERT INTO deletion_requests (user_id, requested_at, scheduled_for, status)
             VALUES ($1, now(), (now() - interval '1 minute')::text, $2) RETURNING id`,
            [userId, status],
          )
        ).rows[0] as { id: string }
      ).id;

    // The snapshot: C has a due, scheduled request; D was mid-run; E has not asked yet.
    const cReq = await schedule(c);
    const dReq = await schedule(d, 'running');
    const snapshot = (await q('SELECT * FROM deletion_requests WHERE id = $1', [cReq]))
      .rows[0] as Record<string, unknown>;

    // After the snapshot: C's and E's deletions complete, each writing its ledger entry.
    await runAccountDeletion(deps, c, cReq);
    const eReq = await schedule(e);
    await runAccountDeletion(deps, e, eReq);
    expect([...ledger.entries.values()].map((x) => x.userId)).toEqual(
      expect.arrayContaining([c, e]),
    );

    // The restore: C, E and their rows come back; C's request is `scheduled` again and E's request
    // does not exist yet. Nothing in the restored database says C or E must be gone.
    await q('DELETE FROM deletion_requests WHERE id = ANY($1)', [[cReq, eReq]]);
    await seedUser(c);
    await seedUser(e);
    await q(
      `INSERT INTO deletion_requests (id, user_id, requested_at, scheduled_for, status)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        snapshot['id'],
        snapshot['user_id'],
        snapshot['requested_at'],
        snapshot['scheduled_for'],
        'scheduled',
      ],
    );

    const out = await reapplyCompletedDeletions({ data, keyring, ledger });
    expect([...out.redeleted].sort()).toEqual([c, e].sort());
    expect(out.rescheduled).toEqual([dReq]);
    expect(out.sources.ledger).toBeGreaterThanOrEqual(2);
    for (const gone of [c, e]) {
      expect(await count('SELECT count(*)::int AS n FROM users WHERE id = $1', gone)).toBe(0);
      expect(
        await count('SELECT count(*)::int AS n FROM notifications WHERE user_id = $1', gone),
      ).toBe(0);
    }
    // Open requests are closed, and E's proof row is back (it postdated the snapshot).
    const rows = await q(
      'SELECT id, status FROM deletion_requests WHERE id = ANY($1) ORDER BY id',
      [[cReq, eReq, dReq]],
    );
    expect(rows.rows).toEqual(
      [
        { id: cReq, status: 'completed' },
        { id: eReq, status: 'completed' },
        { id: dReq, status: 'scheduled' },
      ].sort((x, y) => x.id.localeCompare(y.id)),
    );
    // D (cut mid-run, in no source) and B stay until their own workflow runs.
    expect(await count('SELECT count(*)::int AS n FROM users WHERE id = $1', d)).toBe(1);
    expect(await count('SELECT count(*)::int AS n FROM users WHERE id = $1', b)).toBe(1);

    const again = await reapplyCompletedDeletions({ data, keyring, ledger });
    expect(again).toMatchObject({ redeleted: [], rescheduled: [] });
  });
});
