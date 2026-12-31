/**
 * T-991 on real Postgres: a code is spent once, only while it is live, and only its hash is stored.
 */
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertUser } from './auth-repo.js';
import { type Database } from './client.js';
import { redeemInvite } from './invites.js';
import { withUserTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  type TestDatabase,
} from './__tests__/db.js';

const hashOf = (code: string) => createHash('sha256').update(code).digest();

describe.skipIf(DATABASE_URL === undefined)('invitations (T-991)', () => {
  let tdb: TestDatabase;
  let db: Database;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
  });
  afterAll(async () => {
    await tdb.drop();
  });

  const invite = async (code: string, extra: { expired?: boolean; cancelled?: boolean } = {}) => {
    await tdb.pool.query(
      `INSERT INTO invites (id, code_hash, expires_at, cancelled_at)
       VALUES (gen_random_uuid(), $1, now() + ($2::int * interval '1 day'), $3)`,
      [hashOf(code), extra.expired ? -1 : 14, extra.cancelled ? new Date() : null],
    );
  };
  /** The sign-up as the API runs it: the user row and the spend in one transaction. */
  const signUp = async (code: string): Promise<boolean> => {
    const id = randomUUID();
    try {
      await withUserTx(db, id, async (tx) => {
        await insertUser(tx, {
          id,
          workosUserId: `w_${id}`,
          email: `${id}@x.test`,
          verifiedAt: new Date(),
        });
        if (!(await redeemInvite(tx, hashOf(code)))) throw new Error('no invite');
      });
      return true;
    } catch (e) {
      if (e instanceof Error && e.message === 'no invite') return false;
      throw e;
    }
  };
  const users = async () =>
    Number((await tdb.pool.query<{ n: string }>('SELECT count(*) AS n FROM users')).rows[0]?.n);

  it('T-991 AC 1: an unknown, used, expired or cancelled code makes no account', async () => {
    await invite('used');
    await invite('old', { expired: true });
    await invite('gone', { cancelled: true });
    expect(await signUp('used')).toBe(true);
    const before = await users();
    for (const code of ['used', 'old', 'gone', 'guessed']) expect(await signUp(code)).toBe(false);
    expect(await users()).toBe(before);
  });

  it('T-991 AC 2: two sign-ups racing on one code create one account', async () => {
    await invite('race');
    const before = await users();
    const results = await Promise.all([signUp('race'), signUp('race')]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await users()).toBe(before + 1);
  });

  it('T-991 AC 4: the app role cannot read a stored hash or change a code', async () => {
    const id = randomUUID();
    await expect(
      withUserTx(db, id, (tx) => tx.execute('SELECT code_hash FROM invites')),
    ).rejects.toThrow();
    await expect(
      withUserTx(db, id, (tx) => tx.execute('UPDATE invites SET used_at = NULL')),
    ).rejects.toThrow();
  });
});
