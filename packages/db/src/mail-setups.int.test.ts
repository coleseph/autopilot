/**
 * T-1017, real Postgres: Gmail's confirmation is shown once. One set-up at a time, open for 30 minutes,
 * written once by the sorter, taken once by the person, and invisible to everybody else.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DataAccessHandle } from './access.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from './__tests__/db.js';
import {
  deleteEndedSetups,
  openSetupFor,
  readOpenMailSetup,
  startMailSetup,
  storeSetupCode,
  takeSetupCode,
} from './mail-setups.js';

describe.skipIf(DATABASE_URL === undefined)('mail_setups (T-1017)', () => {
  let tdb: TestDatabase;
  let app: DataAccessHandle;
  let mail: DataAccessHandle;
  beforeAll(async () => {
    tdb = await createTestDatabase();
    app = await loginDataAccess(tdb, 'app');
    mail = await loginDataAccess(tdb, 'mail');
  });
  afterAll(async () => {
    await app.close();
    await mail.close();
    await tdb.drop();
  });

  async function person() {
    const user = randomUUID();
    const address = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${user}`,
      `${user}@example.test`,
    ]);
    const hash = randomBytes(32).toString('hex');
    await tdb.pool.query("INSERT INTO mail_address_hashes VALUES (decode($1, 'hex'))", [hash]);
    await tdb.pool.query(
      `INSERT INTO mail_addresses (id, user_id, way, domain, enc_address, address_hash, mailbox_hash)
       VALUES ($1, $2, 'forwarding', 'in.replies.example', '\\x01', decode($3, 'hex'), decode($4, 'hex'))`,
      [address, user, hash, randomBytes(32).toString('hex')],
    );
    return { user, address };
  }
  const sealed = { enc: new Uint8Array([1, 2, 3]), wrapped: new Uint8Array([9, 9]) };

  it('the sorter stores a sealed code once, and the person takes it once', async () => {
    const p = await person();
    const id = await app.withUserTx(p.user, (tx) => startMailSetup(tx, p.user, p.address));
    expect(await mail.withUserTx(p.user, (tx) => openSetupFor(tx, p.user, p.address))).toEqual({
      id,
    });
    expect(await mail.withUserTx(p.user, (tx) => storeSetupCode(tx, id, sealed))).toBe(true);
    // The second code of the same set-up is not kept.
    expect(await mail.withUserTx(p.user, (tx) => storeSetupCode(tx, id, sealed))).toBe(false);
    expect(await mail.withUserTx(p.user, (tx) => openSetupFor(tx, p.user, p.address))).toBeNull();
    const state = await app.withUserTx(p.user, (tx) => readOpenMailSetup(tx, p.user));
    expect(state).toMatchObject({ id, hasCode: true, shown: false });
    const got = await app.withUserTx(p.user, (tx) => takeSetupCode(tx, p.user, id));
    expect([...(got?.enc ?? [])]).toEqual([1, 2, 3]);
    expect([...(got?.wrapped ?? [])]).toEqual([9, 9]);
    // Shown once: the second time there is nothing, and the row holds no code.
    expect(await app.withUserTx(p.user, (tx) => takeSetupCode(tx, p.user, id))).toBeNull();
    const row = await tdb.pool.query<{ enc_code: unknown; shown_at: unknown }>(
      'SELECT enc_code, shown_at FROM mail_setups WHERE id = $1',
      [id],
    );
    expect(row.rows[0]?.enc_code).toBeNull();
    expect(row.rows[0]?.shown_at).not.toBeNull();
    // And a shown set-up takes no later code.
    expect(await mail.withUserTx(p.user, (tx) => storeSetupCode(tx, id, sealed))).toBe(false);
  });

  it('an ended set-up stores nothing and shows nothing; starting again replaces it', async () => {
    const p = await person();
    const id = await app.withUserTx(p.user, (tx) => startMailSetup(tx, p.user, p.address));
    await tdb.pool.query(
      "UPDATE mail_setups SET expires_at = now() - interval '1 minute' WHERE id = $1",
      [id],
    );
    expect(await mail.withUserTx(p.user, (tx) => storeSetupCode(tx, id, sealed))).toBe(false);
    expect(await app.withUserTx(p.user, (tx) => readOpenMailSetup(tx, p.user))).toBeNull();
    expect(await app.withUserTx(p.user, (tx) => takeSetupCode(tx, p.user, id))).toBeNull();
    const second = await app.withUserTx(p.user, (tx) => startMailSetup(tx, p.user, p.address));
    expect(second).not.toBe(id);
    const n = await tdb.pool.query(
      'SELECT count(*)::int AS n FROM mail_setups WHERE user_id = $1',
      [p.user],
    );
    expect(n.rows[0]?.n).toBe(1);
  });

  it('nobody else can read, take or write it', async () => {
    const a = await person();
    const b = await person();
    const id = await app.withUserTx(a.user, (tx) => startMailSetup(tx, a.user, a.address));
    await mail.withUserTx(a.user, (tx) => storeSetupCode(tx, id, sealed));
    expect(await app.withUserTx(b.user, (tx) => readOpenMailSetup(tx, b.user))).toBeNull();
    expect(await app.withUserTx(b.user, (tx) => takeSetupCode(tx, b.user, id))).toBeNull();
    expect(await app.withUserTx(b.user, (tx) => takeSetupCode(tx, a.user, id))).toBeNull();
    expect(await mail.withUserTx(b.user, (tx) => storeSetupCode(tx, id, sealed))).toBe(false);
    // The person's own read still finds the code there.
    expect(await app.withUserTx(a.user, (tx) => readOpenMailSetup(tx, a.user))).toMatchObject({
      hasCode: true,
    });
  });

  it('the clean-up removes what ended an hour ago', async () => {
    const p = await person();
    const id = await app.withUserTx(p.user, (tx) => startMailSetup(tx, p.user, p.address));
    await tdb.pool.query(
      "UPDATE mail_setups SET expires_at = now() - interval '2 hours' WHERE id = $1",
      [id],
    );
    const worker = await loginDataAccess(tdb, 'worker');
    try {
      expect(await worker.withUserTx(p.user, (tx) => deleteEndedSetups(tx))).toBe(1);
    } finally {
      await worker.close();
    }
  });
});
