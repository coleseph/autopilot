/** T-711 part 3: enqueueing an outbox row wakes a listening worker; the listener survives a drop. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDataAccess, type DataAccessHandle } from './access.js';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';

const until = async (check: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe.skipIf(DATABASE_URL === undefined)('outbox LISTEN/NOTIFY wake (T-711)', () => {
  let tdb: TestDatabase;
  let data: DataAccessHandle;
  const user = randomUUID();

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = createDataAccess({
      connectionString: new URL(`/${tdb.name}`, DATABASE_URL).href,
      max: 3,
    });
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${user}`,
      `${user}@x.test`,
    ]);
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  const enqueue = (n = 1) =>
    tdb.pool.query(
      `INSERT INTO outbox (user_id, topic, payload, idempotency_key, status)
       SELECT $1, 'workflow.ghost_timer', $2, 'k:' || gen_random_uuid(), 'pending' FROM generate_series(1, $3)`,
      [user, JSON.stringify({ applicationId: randomUUID(), userId: user, days: 7 }), n],
    );

  it('wakes on insert, once per statement and with no payload', async () => {
    let wakes = 0;
    const payloads: string[] = [];
    const watcher = await tdb.pool.connect();
    watcher.on('notification', (m) => payloads.push(m.payload ?? ''));
    await watcher.query('LISTEN outbox_ready');
    const listener = await data.listenOutbox?.({ onReady: () => (wakes += 1) });
    if (listener === undefined) throw new Error('no listener');
    expect(listener.listening).toBe(true);
    await until(() => wakes === 1); // the catch-up wake on connect
    await enqueue(5);
    await until(() => wakes === 2 && payloads.length === 1);
    expect(payloads).toEqual(['']);
    await listener.close();
    expect(listener.listening).toBe(false);
    await enqueue();
    await until(() => payloads.length === 2);
    expect(wakes).toBe(2);
    await watcher.query('UNLISTEN outbox_ready');
    watcher.release();
  });

  it('reconnects after its connection is killed, and wakes again', async () => {
    let wakes = 0;
    const errors: (string | undefined)[] = [];
    const listener = await data.listenOutbox?.({
      onReady: () => (wakes += 1),
      onError: (code) => errors.push(code),
      backoffMs: 50,
    });
    if (listener === undefined) throw new Error('no listener');
    await until(() => wakes === 1);
    await tdb.pool.query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE query = 'LISTEN outbox_ready' AND pid <> pg_backend_pid()",
    );
    await until(() => errors.length > 0 && listener.listening && wakes >= 2);
    expect(errors[0]).toBe('57P01'); // admin_shutdown: a code, never a message
    const before = wakes;
    await enqueue();
    await until(() => wakes > before);
    await listener.close();
  });
});
