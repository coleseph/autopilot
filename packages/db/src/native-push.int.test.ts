/**
 * T-934 part 1: native push columns on push_subscriptions, the shape check, the one-token rules and
 * the cross-account claim function (docs/design/T-934.md section 4). Real roles, no superuser path.
 */
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  asRole,
  createTestDatabase,
  DATABASE_URL,
  sqlState,
  type TestDatabase,
} from './__tests__/db.js';

const SQL_CHECK = '23514';
const SQL_UNIQUE = '23505';
const SQL_NO_PRIVILEGE = '42501';

describe.skipIf(DATABASE_URL === undefined)('native push storage (T-934)', () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  const alice = randomUUID();
  const bob = randomUUID();
  const token = (n: number): Buffer => Buffer.from(`sealed-token-${String(n)}`);
  const hash = (n: number): Buffer => Buffer.from(`hash-${String(n).padStart(2, '0')}`.repeat(4));

  beforeAll(async () => {
    db = await createTestDatabase();
    pool = db.pool;
    for (const [i, id] of [alice, bob].entries())
      await pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_push_${String(i)}`,
        `${String(i)}@push.test`,
      ]);
  });

  afterAll(async () => {
    await db.drop();
  });

  const native = (
    c: pg.PoolClient,
    user: string,
    provider: string,
    n: number,
    env: string | null,
    pairing: string = randomUUID(),
  ): Promise<pg.QueryResult> =>
    c.query(
      `INSERT INTO push_subscriptions (user_id, provider, pairing_id, enc_device_token, device_token_hash, apns_env)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [user, provider, pairing, token(n), hash(n), env],
    );

  it('a web push row without a provider reads as webpush and holds no native field', async () => {
    await asRole(pool, 'autopilot_app', alice, async (c) => {
      await c.query(
        `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, enc_auth_secret) VALUES ($1, 'https://push.test/a', 'k', $2)`,
        [alice, Buffer.from('s')],
      );
      const r = await c.query<{ provider: string; pairing_id: string | null }>(
        'SELECT provider, pairing_id FROM push_subscriptions',
      );
      expect(r.rows).toEqual([{ provider: 'webpush', pairing_id: null }]);
    });
  });

  it('accepts a well-formed apns row and a well-formed fcm row', async () => {
    await asRole(pool, 'autopilot_app', alice, async (c) => {
      await native(c, alice, 'apns', 1, 'production');
      await native(c, alice, 'fcm', 2, null);
      const r = await c.query('SELECT provider FROM push_subscriptions ORDER BY provider');
      expect(r.rows.map((x: { provider: string }) => x.provider)).toEqual(['apns', 'fcm']);
    });
  });

  it('refuses rows that mix web and native fields or name an unknown provider', async () => {
    await asRole(pool, 'autopilot_app', alice, async (c) => {
      const attempts: [string, unknown[]][] = [
        // a web row carrying a device token
        [
          `INSERT INTO push_subscriptions (user_id, provider, endpoint, enc_device_token) VALUES ($1, 'webpush', 'https://x.test', $2)`,
          [alice, token(3)],
        ],
        // an apns row without its environment
        [
          `INSERT INTO push_subscriptions (user_id, provider, pairing_id, enc_device_token, device_token_hash) VALUES ($1, 'apns', $2, $3, $4)`,
          [alice, randomUUID(), token(4), hash(4)],
        ],
        // an fcm row with an apns environment
        [
          `INSERT INTO push_subscriptions (user_id, provider, pairing_id, enc_device_token, device_token_hash, apns_env) VALUES ($1, 'fcm', $2, $3, $4, 'sandbox')`,
          [alice, randomUUID(), token(5), hash(5)],
        ],
        // a native row that also has a web endpoint
        [
          `INSERT INTO push_subscriptions (user_id, provider, pairing_id, enc_device_token, device_token_hash, endpoint) VALUES ($1, 'fcm', $2, $3, $4, 'https://x.test')`,
          [alice, randomUUID(), token(6), hash(6)],
        ],
        // a native row without a pairing
        [
          `INSERT INTO push_subscriptions (user_id, provider, enc_device_token, device_token_hash) VALUES ($1, 'fcm', $2, $3)`,
          [alice, token(7), hash(7)],
        ],
        [
          `INSERT INTO push_subscriptions (user_id, provider, endpoint) VALUES ($1, 'carrier-pigeon', 'https://x.test')`,
          [alice],
        ],
        [
          `INSERT INTO push_subscriptions (user_id, provider, pairing_id, enc_device_token, device_token_hash, apns_env) VALUES ($1, 'apns', $2, $3, $4, 'staging')`,
          [alice, randomUUID(), token(8), hash(8)],
        ],
      ];
      for (const [text, values] of attempts)
        expect(await sqlState(c, text, values)).toBe(SQL_CHECK);
    });
  });

  it('a phone has one token, and a token is on one row per provider', async () => {
    await asRole(pool, 'autopilot_app', alice, async (c) => {
      const pairing = randomUUID();
      await native(c, alice, 'fcm', 10, null, pairing);
      expect(
        await sqlState(
          c,
          `INSERT INTO push_subscriptions (user_id, provider, pairing_id, enc_device_token, device_token_hash)
           VALUES ($1, 'fcm', $2, $3, $4)`,
          [alice, pairing, token(11), hash(11)],
        ),
      ).toBe(SQL_UNIQUE);
      expect(
        await sqlState(
          c,
          `INSERT INTO push_subscriptions (user_id, provider, pairing_id, enc_device_token, device_token_hash)
           VALUES ($1, 'fcm', $2, $3, $4)`,
          [alice, randomUUID(), token(12), hash(10)],
        ),
      ).toBe(SQL_UNIQUE);
    });
  });

  it('a notification starts with an empty push_sent_to', async () => {
    await asRole(pool, 'autopilot_app', alice, async (c) => {
      await c.query(
        `INSERT INTO notifications (user_id, channel, kind, dedupe_key) VALUES ($1, 'push', 'needs_you', 'k1')`,
        [alice],
      );
      const r = await c.query<{ push_sent_to: string[] }>('SELECT push_sent_to FROM notifications');
      expect(r.rows[0]?.push_sent_to).toEqual([]);
    });
  });

  it("the claim function removes another account's row with that token and returns only a count", async () => {
    await pool.query(
      `INSERT INTO push_subscriptions (user_id, provider, pairing_id, enc_device_token, device_token_hash)
       VALUES ($1, 'fcm', $2, $3, $4)`,
      [alice, randomUUID(), token(20), hash(20)],
    );
    await asRole(pool, 'autopilot_app', bob, async (c) => {
      const seen = await c.query('SELECT 1 FROM push_subscriptions WHERE device_token_hash = $1', [
        hash(20),
      ]);
      expect(seen.rowCount).toBe(0);
      const r = await c.query<{ claimed: number }>(
        'SELECT app_push_claim_native_token($1) AS claimed',
        [hash(20)],
      );
      expect(r.rows).toEqual([{ claimed: 1 }]);
    });
    // asRole rolls back: the delete only shows inside the call, so check the return, then the data.
    const still = await pool.query(
      'SELECT 1 FROM push_subscriptions WHERE device_token_hash = $1',
      [hash(20)],
    );
    expect(still.rowCount).toBe(1);
  });

  it("the claim function leaves the caller's own row and rows with other tokens alone", async () => {
    await pool.query(
      `INSERT INTO push_subscriptions (user_id, provider, pairing_id, enc_device_token, device_token_hash)
       VALUES ($1, 'fcm', $2, $3, $4), ($1, 'fcm', $5, $6, $7)`,
      [bob, randomUUID(), token(21), hash(21), randomUUID(), token(22), hash(22)],
    );
    await asRole(pool, 'autopilot_app', bob, async (c) => {
      const r = await c.query<{ claimed: number }>(
        'SELECT app_push_claim_native_token($1) AS claimed',
        [hash(21)],
      );
      expect(r.rows[0]?.claimed).toBe(0);
      const mine = await c.query('SELECT 1 FROM push_subscriptions WHERE device_token_hash = $1', [
        hash(21),
      ]);
      expect(mine.rowCount).toBe(1);
    });
  });

  it('only the app role may run the claim function, and it needs a signed-in user', async () => {
    await asRole(pool, 'autopilot_worker', alice, async (c) => {
      expect(await sqlState(c, 'SELECT app_push_claim_native_token($1)', [hash(30)])).toBe(
        SQL_NO_PRIVILEGE,
      );
    });
    await asRole(pool, 'autopilot_analytics', null, async (c) => {
      expect(await sqlState(c, 'SELECT app_push_claim_native_token($1)', [hash(30)])).toBe(
        SQL_NO_PRIVILEGE,
      );
    });
    await asRole(pool, 'autopilot_app', null, async (c) => {
      expect(await sqlState(c, 'SELECT app_push_claim_native_token($1)', [hash(30)])).toBe(
        SQL_NO_PRIVILEGE,
      );
    });
  });

  it('opening the gate yourself reads and deletes nothing across accounts', async () => {
    await asRole(pool, 'autopilot_app', bob, async (c) => {
      await c.query("SELECT set_config('app.push_token_claim', 'on', true)");
      const r = await c.query('SELECT 1 FROM push_subscriptions WHERE user_id = $1', [alice]);
      expect(r.rowCount).toBe(0);
      const d = await c.query('DELETE FROM push_subscriptions WHERE user_id = $1', [alice]);
      expect(d.rowCount).toBe(0);
    });
  });

  it('the analytics role sees the S0 and S1 columns and no token column', async () => {
    await asRole(pool, 'autopilot_analytics', null, async (c) => {
      await c.query('SELECT provider, pairing_id, apns_env FROM push_subscriptions');
      for (const col of ['enc_device_token', 'device_token_hash'])
        expect(await sqlState(c, `SELECT ${col} FROM push_subscriptions`)).toBe(SQL_NO_PRIVILEGE);
    });
  });
});
