/** Known sign-in devices (T-510 CO-21): RLS, sign-up, the hourly cap, held summaries and eviction. */
import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import {
  flushHeldDevices,
  KNOWN_DEVICES_CAP,
  listKnownDevices,
  NEW_DEVICE_NOTICES_PER_HOUR,
  recordSignInDevice,
} from './known-devices.js';
import { withUserTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

const T0 = new Date('2027-01-10T12:00:00Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const deviceHash = (userId: string, deviceId: string) =>
  new Uint8Array(createHmac('sha256', 'test-device-key').update(`${userId}:${deviceId}`).digest());

describe.skipIf(DATABASE_URL === undefined)('T-510 CO-21 known devices', () => {
  let tdb: TestDatabase;
  let db: Database;

  const newUser = async () => {
    const id = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      id,
      `w_${id}`,
      `${id}@x.test`,
    ]);
    return id;
  };
  const signIn = (userId: string, device: string, now: Date, signUp = false) =>
    withUserTx(db, userId, (tx) =>
      recordSignInDevice(tx, { userId, deviceHash: deviceHash(userId, device), signUp, now }),
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('the sign-up device is recorded silently; the same device is then known', async () => {
    const u = await newUser();
    expect(await signIn(u, 'laptop', at(0), true)).toEqual({ kind: 'sign_up' });
    expect(await signIn(u, 'laptop', at(5))).toEqual({ kind: 'known' });
  });

  it('a user with no known devices who did not just sign up gets a notice (rollout, purge, eviction)', async () => {
    const u = await newUser();
    expect(await signIn(u, 'old-laptop', at(0))).toEqual({ kind: 'notify', others: 0 });
  });

  it('two new devices inside one window each get their own notice', async () => {
    const u = await newUser();
    await signIn(u, 'owner', at(0), true);
    expect(await signIn(u, 'owner-phone', at(1))).toEqual({ kind: 'notify', others: 0 });
    expect(await signIn(u, 'attacker', at(2))).toEqual({ kind: 'notify', others: 0 });
  });

  it('past the hourly cap a device is held, then reported by the summary or the next notice', async () => {
    const u = await newUser();
    for (let i = 0; i < NEW_DEVICE_NOTICES_PER_HOUR; i += 1)
      expect(await signIn(u, `d${i}`, at(i))).toEqual({ kind: 'notify', others: 0 });
    const held = await signIn(u, 'burst-1', at(10));
    expect(held).toEqual({ kind: 'held', windowEndsAt: at(60) });
    expect(await signIn(u, 'burst-2', at(11))).toMatchObject({ kind: 'held' });
    // The summary at the end of the window reports both held devices once.
    expect(await withUserTx(db, u, (tx) => flushHeldDevices(tx, u, at(60)))).toBe(2);
    expect(await withUserTx(db, u, (tx) => flushHeldDevices(tx, u, at(61)))).toBe(0);

    // Or a later notice carries them as `others`.
    const v = await newUser();
    for (let i = 0; i < NEW_DEVICE_NOTICES_PER_HOUR; i += 1) await signIn(v, `d${i}`, at(i));
    await signIn(v, 'burst', at(10));
    expect(await signIn(v, 'later', at(70))).toEqual({ kind: 'notify', others: 1 });
    expect(await withUserTx(db, v, (tx) => flushHeldDevices(tx, v, at(71)))).toBe(0);
  });

  it('keeps at most the cap of devices, evicting the oldest notified one and never a held one', async () => {
    const u = await newUser();
    for (let i = 0; i < KNOWN_DEVICES_CAP + 3; i += 1) await signIn(u, `d${i}`, at(i * 61));
    const rows = await withUserTx(db, u, (tx) => listKnownDevices(tx, u));
    expect(rows).toHaveLength(KNOWN_DEVICES_CAP);
    // d0 was evicted, so it is new again and notifies.
    expect(await signIn(u, 'd0', at(5000))).toMatchObject({ kind: 'notify' });
  });

  it('a burst past the device cap cannot reopen the hourly cap, and every held device is still reported', async () => {
    const u = await newUser();
    for (let i = 0; i < NEW_DEVICE_NOTICES_PER_HOUR; i += 1) await signIn(u, `n${i}`, at(i));
    const burst = KNOWN_DEVICES_CAP;
    for (let i = 0; i < burst; i += 1)
      expect(await signIn(u, `h${i}`, at(10 + i))).toMatchObject({ kind: 'held' });
    expect(await withUserTx(db, u, (tx) => flushHeldDevices(tx, u, at(60)))).toBe(burst);
  });

  it('RLS: one user never sees or matches another user`s devices', async () => {
    const a = await newUser();
    const b = await newUser();
    await signIn(a, 'shared-id', at(0), true);
    // Same cookie id, other user: a different hash, and a fresh device for b.
    expect(await signIn(b, 'shared-id', at(1))).toEqual({ kind: 'notify', others: 0 });
    expect(await withUserTx(db, b, (tx) => listKnownDevices(tx, a))).toEqual([]);
    const seen = await withUserTx(db, b, (tx) =>
      tx.execute('SELECT count(*)::int AS n FROM known_devices'),
    );
    expect(seen.rows[0]).toEqual({ n: 1 });
    // A row for another user cannot be written from b's transaction.
    await expect(
      withUserTx(db, b, (tx) =>
        recordSignInDevice(tx, {
          userId: a,
          deviceHash: deviceHash(a, 'x'),
          signUp: false,
          now: at(2),
        }),
      ),
    ).rejects.toThrow();
  });

  it('rows go with the user, and the stored value is the hash, never the cookie id', async () => {
    const u = await newUser();
    await signIn(u, 'cookie-id-123', at(0), true);
    const raw = await tdb.pool.query<{ device_hash: Buffer }>(
      'SELECT device_hash FROM known_devices WHERE user_id = $1',
      [u],
    );
    expect(raw.rows[0]?.device_hash.length).toBe(32);
    expect(raw.rows[0]?.device_hash.toString('latin1')).not.toContain('cookie-id-123');
    await tdb.pool.query('DELETE FROM users WHERE id = $1', [u]);
    const left = await tdb.pool.query('SELECT 1 FROM known_devices WHERE user_id = $1', [u]);
    expect(left.rowCount).toBe(0);
  });
});
