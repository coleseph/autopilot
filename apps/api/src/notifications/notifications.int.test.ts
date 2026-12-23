/** T-717 part 3: web push subscribe and unsubscribe against real Postgres 16 (RLS, limits, KMS binding, audit). Skipped when DATABASE_URL is unset. */
import { randomUUID } from 'node:crypto';
import { MAX_PUSH_SUBSCRIPTIONS, NOTIFICATION_KINDS } from '@autopilot/contracts';
import { LocalKms } from '@autopilot/crypto';
import { createDataAccess, type DataAccess } from '@autopilot/db';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDeps } from '../../test/helpers';
import { buildApp } from '../app';
import { createNotificationsService } from './service';

const A = randomUUID();
const B = randomUUID();
// Filler bytes, so no key-shaped literal sits in the repository.
const KEYS = {
  p256dh: Buffer.alloc(65, 7).toString('base64url'),
  auth: Buffer.alloc(16, 7).toString('base64url'),
};
const endpoint = (n: number) => `https://fcm.googleapis.com/fcm/send/device-${String(n)}`;

describe.skipIf(DATABASE_URL === undefined)('T-717 push subscriptions (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;
  const kms = new LocalKms();
  const notifyKey = kms.createKey();

  const call = (user: string, url: string, body: object) =>
    app.inject({
      method: 'POST',
      url,
      headers: { 'x-test-user': user, 'x-csrf-token': 'csrf-1' },
      payload: body,
    });
  const subscribe = (user: string, n: number, keys = KEYS) =>
    call(user, '/v1/notifications/push', { endpoint: endpoint(n), keys });
  const rows = (user: string) =>
    tdb.pool.query<{ id: string; endpoint: string; enc_auth_secret: Buffer }>(
      'SELECT id, endpoint, enc_auth_secret FROM push_subscriptions WHERE user_id = $1 ORDER BY created_at, id',
      [user],
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(DATABASE_URL ?? '');
    url.pathname = `/${tdb.name}`;
    data = createDataAccess({ connectionString: url.href });
    for (const [id, n] of [
      [A, 'a'],
      [B, 'b'],
    ] as const) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${n}`,
        `${n}@x.test`,
      ]);
    }
    const db = { withUserTx: data.withUserTx.bind(data), ping: () => Promise.resolve() };
    app = await buildApp(
      testDeps({
        db,
        notifications: createNotificationsService({ db, kms, notifyKeyId: notifyKey }),
        principals: {
          resolve: (h) => {
            if (typeof h['x-test-user'] !== 'string') return Promise.resolve(null);
            const at = Math.floor(Date.now() / 1000);
            return Promise.resolve({
              userId: h['x-test-user'],
              audience: 'web',
              csrfToken: 'csrf-1',
              authTime: at,
              sid: 'sid-1',
              idpUserId: `idp-${h['x-test-user']}`,
              stepUp: { at, method: 'passkey' as const },
            });
          },
        },
      }),
    );
  });
  afterAll(async () => {
    await app.close();
    await data.close();
    await tdb.drop();
  });

  it('stores the subscription with the auth secret sealed under the notify key and its own context', async () => {
    const res = await subscribe(A, 1);
    expect(res.statusCode, res.body).toBe(200);
    const { id } = res.json<{ id: string }>();
    const [row] = (await rows(A)).rows;
    expect(row?.id).toBe(id);
    const sealed = new Uint8Array(row?.enc_auth_secret ?? []);
    // The stored bytes are not the plain secret, and open only with this row's context.
    expect(Buffer.from(sealed).includes(Buffer.from(KEYS.auth, 'base64url'))).toBe(false);
    const open = await kms.decrypt(notifyKey, sealed, {
      user_id: A,
      subscription_id: id,
      purpose: 'push',
    });
    expect(Buffer.from(open).toString('base64url')).toBe(KEYS.auth);
    await expect(
      kms.decrypt(notifyKey, sealed, { user_id: B, subscription_id: id, purpose: 'push' }),
    ).rejects.toThrow();
    const audit = await tdb.pool.query(
      "SELECT target_id FROM audit_events WHERE user_id = $1 AND action = 'notify.push_subscribed'",
      [A],
    );
    expect(audit.rows.map((r: { target_id: string }) => r.target_id)).toContain(id);
  });

  it('subscribing the same endpoint again replaces the row instead of adding one', async () => {
    await subscribe(A, 1);
    expect((await rows(A)).rows.filter((r) => r.endpoint === endpoint(1))).toHaveLength(1);
  });

  it('refuses an endpoint outside the allow-list before anything is stored', async () => {
    const before = (await rows(A)).rows.length;
    const res = await call(A, '/v1/notifications/push', {
      endpoint: 'https://169.254.169.254/latest/meta-data',
      keys: KEYS,
    });
    expect(res.statusCode).toBe(400);
    expect((await rows(A)).rows).toHaveLength(before);
  });

  it(`keeps at most ${String(MAX_PUSH_SUBSCRIPTIONS)} subscriptions and evicts the oldest`, async () => {
    for (let n = 2; n <= MAX_PUSH_SUBSCRIPTIONS + 2; n++) await subscribe(A, n);
    const list = (await rows(A)).rows.map((r) => r.endpoint);
    expect(list).toHaveLength(MAX_PUSH_SUBSCRIPTIONS);
    expect(list).not.toContain(endpoint(1));
    expect(list).toContain(endpoint(MAX_PUSH_SUBSCRIPTIONS + 2));
  });

  it('a user cannot see or remove another user’s subscription (RLS)', async () => {
    await subscribe(B, 100);
    const gone = await call(A, '/v1/notifications/push/remove', { endpoint: endpoint(100) });
    expect(gone.statusCode, gone.body).toBe(200);
    expect(gone.json<{ removed: boolean }>().removed).toBe(false);
    expect((await rows(B)).rows).toHaveLength(1);
  });

  it('unsubscribing removes the row and audits it', async () => {
    const res = await call(B, '/v1/notifications/push/remove', { endpoint: endpoint(100) });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<{ removed: boolean }>().removed).toBe(true);
    expect((await rows(B)).rows).toHaveLength(0);
    const audit = await tdb.pool.query(
      "SELECT 1 FROM audit_events WHERE user_id = $1 AND action = 'notify.push_unsubscribed'",
      [B],
    );
    expect(audit.rowCount).toBe(1);
  });

  describe('preferences (part 4)', () => {
    const SAVE = {
      kinds: [{ kind: 'needs_you', email: false, push: true }],
      digestHour: 17,
      quiet: { enabled: false, start: '23:30', end: '06:15' },
      timezone: 'Europe/Berlin',
    };
    const get = (user: string) =>
      app.inject({
        method: 'GET',
        url: '/v1/notifications/prefs',
        headers: { 'x-test-user': user },
      });
    const put = (user: string, body: object) =>
      app.inject({
        method: 'PUT',
        url: '/v1/notifications/prefs',
        headers: { 'x-test-user': user, 'x-csrf-token': 'csrf-1' },
        payload: body,
      });

    it('returns the defaults before anything is saved', async () => {
      const res = await get(A);
      expect(res.statusCode, res.body).toBe(200);
      const view = res.json<{ timezone: string; digestHour: number; kinds: { kind: string }[] }>();
      expect(view.timezone).toBe('UTC');
      expect(view.digestHour).toBe(8);
      expect(view.kinds).toHaveLength(NOTIFICATION_KINDS.length);
    });

    it('saves, reads back, stores the shape the delivery pipeline reads, and audits', async () => {
      const res = await put(A, SAVE);
      expect(res.statusCode, res.body).toBe(200);
      const view = res.json<{ kinds: { kind: string; email: boolean; push: boolean }[] }>();
      expect(view.kinds.find((k) => k.kind === 'needs_you')).toMatchObject({
        email: false,
        push: true,
      });
      const row = await tdb.pool.query<{ notification_prefs: unknown; timezone: string }>(
        'SELECT notification_prefs, timezone FROM user_settings WHERE user_id = $1',
        [A],
      );
      expect(row.rows[0]?.timezone).toBe('Europe/Berlin');
      expect(row.rows[0]?.notification_prefs).toEqual({
        kinds: { needs_you: { email: false, push: true } },
        digestHour: 17,
      });
      const audit = await tdb.pool.query(
        "SELECT 1 FROM audit_events WHERE user_id = $1 AND action = 'notify.prefs_changed'",
        [A],
      );
      expect(audit.rowCount).toBe(1);
      // A second save updates the one row.
      expect((await put(A, { ...SAVE, digestHour: 6 })).statusCode).toBe(200);
      const count = await tdb.pool.query('SELECT 1 FROM user_settings WHERE user_id = $1', [A]);
      expect(count.rowCount).toBe(1);
    });

    it('keeps one user’s settings from another', async () => {
      const res = await get(B);
      expect(res.json<{ timezone: string }>().timezone).toBe('UTC');
    });

    it('refuses a bad zone and an account kind', async () => {
      expect((await put(A, { ...SAVE, timezone: 'Mars/Base' })).statusCode).toBe(400);
      const account = { ...SAVE, kinds: [{ kind: 'billing_blocked', email: false, push: false }] };
      expect((await put(A, account)).statusCode).toBe(400);
    });

    it('serves the VAPID public key, null when unset', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/notifications/vapid-public-key',
        headers: { 'x-test-user': A },
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json<{ publicKey: string | null }>().publicKey).toBeNull();
    });
  });

  it('fails closed when no notify key is configured', async () => {
    const db = { withUserTx: data.withUserTx.bind(data), ping: () => Promise.resolve() };
    const svc = createNotificationsService({ db, kms, notifyKeyId: undefined });
    await expect(svc.subscribePush(A, { endpoint: endpoint(1), keys: KEYS })).rejects.toThrow(
      /not available/,
    );
  });
});
