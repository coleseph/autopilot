/**
 * T-1014: what the database itself holds about the addresses for employers' replies, whatever the code
 * above it asks. The gate trusts a row's state, so a closed address stays closed, and nobody gets an
 * address that somebody had. Every statement here runs as the app's own login.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { Ciphertext } from '@autopilot/crypto';
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from './__tests__/db.js';
import type { DataAccessHandle } from './index.js';
import { claimMailAddress } from './mail-addresses.js';

const refused = { cause: { code: '23514' } };

describe.skipIf(DATABASE_URL === undefined)('mail addresses in the database (T-1014)', () => {
  let tdb: TestDatabase;
  let app: DataAccessHandle;
  beforeAll(async () => {
    tdb = await createTestDatabase();
    app = await loginDataAccess(tdb, 'app');
  });
  afterAll(async () => {
    await app.close();
    await tdb.drop();
  });

  const newUser = async () => {
    const id = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      id,
      `w_${id}`,
      `${id}@example.test`,
    ]);
    return id;
  };
  const claim = (
    userId: string,
    way: 'application' | 'forwarding',
    hash = randomBytes(32).toString('hex'),
  ) =>
    app.withUserTx(userId, async (tx) => {
      const taken = await claimMailAddress(tx, {
        id: randomUUID(),
        userId,
        way,
        domain: 'replies.example',
        encAddress: Buffer.from([1]) as Uint8Array as Ciphertext,
        addressHash: hash,
        mailboxHash: way === 'forwarding' ? 'cd'.repeat(32) : null,
      });
      return { taken, hash };
    });
  const asApp = (userId: string, query: SQL) => app.withUserTx(userId, (tx) => tx.execute(query));
  const change = (userId: string, hash: string, set: string) =>
    asApp(
      userId,
      sql`UPDATE mail_addresses SET ${sql.raw(set)} WHERE address_hash = decode(${hash}, 'hex')`,
    );
  const stateOf = async (hash: string) =>
    (
      await tdb.pool.query<{ state: string }>(
        "SELECT state FROM mail_addresses WHERE address_hash = decode($1, 'hex')",
        [hash],
      )
    ).rows[0]?.state;

  it('T-1014: a closed address cannot be opened again, and its end is set once', async () => {
    const id = await newUser();
    const { hash: closed } = await claim(id, 'forwarding');
    const { hash: current } = await claim(id, 'forwarding');
    expect([await stateOf(closed), await stateOf(current)]).toEqual(['closed', 'active']);
    for (const set of [
      "state = 'active', closed_at = NULL",
      "state = 'paused', closed_at = NULL",
      "closed_at = closed_at + interval '1 day'",
      'replaced_at = NULL',
    ])
      await expect(change(id, closed, set)).rejects.toMatchObject(refused);
    expect(await stateOf(closed)).toBe('closed');

    const { hash: replaced } = await claim(id, 'application');
    await claim(id, 'application');
    expect(await stateOf(replaced)).toBe('active');
    await expect(change(id, replaced, 'replaced_at = NULL')).rejects.toMatchObject(refused);
    // Closing an open address of one's own still works.
    await change(id, replaced, "state = 'closed', closed_at = now()");
    expect(await stateOf(replaced)).toBe('closed');
  });

  it('T-1014: an address never becomes another one, for no role at all', async () => {
    const { hash } = await claim(await newUser(), 'application');
    const [other, { hash: taken }] = [await newUser(), await claim(await newUser(), 'application')];
    await tdb.pool.query("DELETE FROM mail_addresses WHERE address_hash = decode($1, 'hex')", [
      taken,
    ]);
    for (const set of [
      "domain = 'other.example'",
      `address_hash = decode('${taken}', 'hex')`,
      "way = 'forwarding', mailbox_hash = sha256('m')",
      `user_id = '${other}'`,
    ])
      await expect(
        tdb.pool.query(
          `UPDATE mail_addresses SET ${set} WHERE address_hash = decode('${hash}', 'hex')`,
        ),
      ).rejects.toMatchObject(refused.cause);
  });

  it('T-1014: the address of a deleted account goes to nobody', async () => {
    const [gone, next] = [await newUser(), await newUser()];
    const { hash } = await claim(gone, 'forwarding');
    await tdb.pool.query('DELETE FROM users WHERE id = $1', [gone]);
    expect(await stateOf(hash)).toBeUndefined();

    await expect(
      asApp(
        next,
        sql`INSERT INTO mail_addresses (user_id, way, domain, enc_address, address_hash, mailbox_hash)
            VALUES (${next}, 'forwarding', 'replies.example', decode('01', 'hex'),
                    decode(${hash}, 'hex'), sha256('m'))`,
      ),
    ).rejects.toMatchObject({ cause: { code: '42501' } });

    const { hash: kept } = await claim(next, 'forwarding');
    expect((await claim(next, 'forwarding', hash)).taken).toBe(false);
    expect(await stateOf(hash)).toBeUndefined();
    // A refused claim leaves the address that the person has alone.
    expect(await stateOf(kept)).toBe('active');
  });
});
