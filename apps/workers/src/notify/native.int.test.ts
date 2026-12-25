/**
 * T-934 part 2 (real Postgres 16): native push targets load only while their pairing is live, a
 * needs-you event reaches a browser and a phone once each even when the phone's first attempt
 * fails, and a token the provider reports gone is deleted.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomUUID } from 'node:crypto';
import { LocalKms } from '@autopilot/crypto';
import { enqueueOutbox, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  seedApplication,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { originIt } from '@autopilot/observability/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import { drainOutboxOnce } from '../workflows/dispatcher.js';
import { createApnsSender } from './apns.js';
import { notifyHandlers, type NotifyDeps } from './deliver.js';
import { createFcmSender } from './fcm.js';
import { fakeApnsTransport, fakeFcmTransport } from './fake-native.js';
import {
  createNativePushEnabled,
  createPushGone,
  createPushTargetLoader,
  createWebPushSender,
} from './push.js';
import { MemoryEmailSender, pushRouter } from './senders.js';

const it = originIt(vitestIt);
const APNS_TOKEN = 'cd'.repeat(32);
const FCM_TOKEN = 'fcm-token:'.padEnd(140, 'y');

describe.skipIf(DATABASE_URL === undefined)('T-934 native push delivery', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const kms = new LocalKms();
  const notifyKey = kms.createKey();
  const user = randomUUID();
  const other = randomUUID();
  let appId: string;

  async function addPairing(
    owner: string,
    opts: { revoked?: boolean; used?: boolean; expired?: boolean } = {},
  ) {
    const pairingId = randomUUID();
    await tdb.pool.query(
      `INSERT INTO extension_pairings (user_id, token_hash, pairing_id, audience, expires_at, revoked_at, used_at,
         device_public_jwk, device_key_thumbprint)
       VALUES ($1, $2, $3, 'mobile', $4, $5, $6, '{"kty":"EC","crv":"P-256","x":"x","y":"y"}', $7)`,
      [
        owner,
        Buffer.from(randomUUID()),
        pairingId,
        new Date(Date.now() + (opts.expired === true ? -60_000 : 3_600_000)),
        opts.revoked === true ? new Date() : null,
        opts.used === true ? new Date() : null,
        randomUUID(),
      ],
    );
    return pairingId;
  }
  async function addNative(
    owner: string,
    provider: 'apns' | 'fcm',
    pairingId: string,
    token = provider === 'apns' ? APNS_TOKEN : FCM_TOKEN,
  ) {
    const id = randomUUID();
    const sealed = Buffer.from(
      await kms.encrypt(notifyKey, Buffer.from(token), {
        user_id: owner,
        subscription_id: id,
        purpose: 'push',
      }),
    );
    await tdb.pool.query(
      `INSERT INTO push_subscriptions (id, user_id, provider, pairing_id, enc_device_token, device_token_hash, apns_env)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        id,
        owner,
        provider,
        pairingId,
        sealed,
        Buffer.from(`hash-${id}`),
        provider === 'apns' ? 'sandbox' : null,
      ],
    );
    return id;
  }
  async function addWeb(owner: string) {
    const id = randomUUID();
    const auth = Buffer.from('auth-secret-0001');
    await tdb.pool.query(
      'INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, enc_auth_secret) VALUES ($1, $2, $3, $4, $5)',
      [
        id,
        owner,
        'https://fcm.googleapis.com/fcm/send/device-web',
        'p256dh-1',
        Buffer.from(
          await kms.encrypt(notifyKey, auth, {
            user_id: owner,
            subscription_id: id,
            purpose: 'push',
          }),
        ),
      ],
    );
    return id;
  }
  const loader = () => createPushTargetLoader({ data, kms, notifyKeyId: notifyKey });

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    for (const id of [user, other])
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${id}`,
        `${id}@example.test`,
      ]);
    appId = await seedApplication(tdb.pool, { userId: user, state: 'needs_you' });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    await tdb.pool.query('DELETE FROM push_subscriptions');
    await tdb.pool.query('DELETE FROM extension_pairings');
    await tdb.pool.query('DELETE FROM outbox');
    await tdb.pool.query('DELETE FROM notifications');
  });

  it('loads a native token only while its pairing is live', async () => {
    const live = await addNative(user, 'apns', await addPairing(user));
    await addNative(user, 'fcm', await addPairing(user, { revoked: true }));
    await addNative(user, 'fcm', await addPairing(user, { expired: true }));
    await addNative(user, 'fcm', await addPairing(user, { used: true }));
    await addNative(other, 'fcm', await addPairing(other));
    const targets = await loader()(user);
    expect(targets).toEqual([
      { provider: 'apns', subscriptionId: live, token: APNS_TOKEN, apnsEnv: 'sandbox' },
    ]);
  });

  it('a pairing revoked by its flag alone stops the next send, row still present', async () => {
    const pairing = await addPairing(user);
    await addNative(user, 'fcm', pairing);
    expect(await loader()(user)).toHaveLength(1);
    await tdb.pool.query('UPDATE extension_pairings SET revoked_at = now() WHERE pairing_id = $1', [
      pairing,
    ]);
    expect(await loader()(user)).toEqual([]);
    expect((await tdb.pool.query('SELECT 1 FROM push_subscriptions')).rowCount).toBe(1);
  });

  it('a bulk pairings floor (ops:revoke pairings, no revoked_at) stops a phone paired before it', async () => {
    const setFloor = (iso: string | null) =>
      tdb.pool.query(
        `INSERT INTO feature_flags (key, default_value) VALUES ('pairings.not_before', $1::jsonb)
         ON CONFLICT (key) DO UPDATE SET default_value = EXCLUDED.default_value`,
        [JSON.stringify(iso)],
      );
    await addNative(user, 'fcm', await addPairing(user));
    try {
      await setFloor(null);
      expect(await loader()(user)).toHaveLength(1);
      await setFloor(new Date(Date.now() - 3_600_000).toISOString());
      expect(await loader()(user)).toHaveLength(1);
      await setFloor(new Date(Date.now() + 3_600_000).toISOString());
      expect(await loader()(user)).toEqual([]);
      expect((await tdb.pool.query('SELECT 1 FROM push_subscriptions')).rowCount).toBe(1);
    } finally {
      await tdb.pool.query("DELETE FROM feature_flags WHERE key = 'pairings.not_before'");
    }
  });

  it('skips a token sealed for another user and reports it', async () => {
    const id = randomUUID();
    await tdb.pool.query(
      `INSERT INTO push_subscriptions (id, user_id, provider, pairing_id, enc_device_token, device_token_hash)
       VALUES ($1, $2, 'fcm', $3, $4, $5)`,
      [
        id,
        user,
        await addPairing(user),
        Buffer.from(
          await kms.encrypt(notifyKey, Buffer.from(FCM_TOKEN), {
            user_id: other,
            subscription_id: id,
            purpose: 'push',
          }),
        ),
        Buffer.from('h'),
      ],
    );
    let skipped = 0;
    const targets = await createPushTargetLoader({
      data,
      kms,
      notifyKeyId: notifyKey,
      onSkipped: (n) => {
        skipped = n;
      },
    })(user);
    expect(targets).toEqual([]);
    expect(skipped).toBe(1);
  });

  async function deliverNeedsYou(deps: NotifyDeps) {
    await data.withUserTx(user, (tx) =>
      enqueueOutbox(tx, {
        trace: testTraceOrigin(),
        userId: user,
        topic: 'notify.needs_you',
        idempotencyKey: `test:${randomUUID()}`,
        payload: { applicationId: appId, userId: user, reason: 'missing_answer' } as never,
      }),
    );
    return drainOutboxOnce(data, notifyHandlers(deps));
  }
  function depsWith(
    web: string[],
    apns = fakeApnsTransport(),
    fcm = fakeFcmTransport(),
  ): NotifyDeps {
    const apnsSender = createApnsSender({
      transport: apns.transport,
      teamId: 'TEAM123456',
      keyId: 'KEY1234567',
      bundleId: 'com.autopilot.app',
      privateKeyPem: PEM,
    });
    const fcmSender = createFcmSender({
      transport: fcm.transport,
      projectId: 'autopilot-test',
      accessTokens: { get: () => Promise.resolve('t'), drop: () => undefined },
    });
    return {
      data,
      email: new MemoryEmailSender(),
      push: pushRouter(
        {
          webpush: createWebPushSender((target) => {
            web.push(target.endpoint);
            return Promise.resolve();
          }),
          apns: apnsSender,
          fcm: fcmSender,
        },
        createNativePushEnabled(data),
      ),
      pushTargets: loader(),
      pushGone: createPushGone(data),
      // Midday UTC: the default quiet hours would defer the push when CI runs at night.
      now: () => new Date('2026-06-15T12:00:00Z'),
    };
  }

  it('one needs-you event reaches a browser and a phone once each, across a retry', async () => {
    const web: string[] = [];
    const apns = fakeApnsTransport();
    const webId = await addWeb(user);
    const phoneId = await addNative(user, 'apns', await addPairing(user));
    // The phone is the second target: the browser has already accepted when Apple answers 503.
    apns.script({ status: 503 });
    const deps = depsWith(web, apns);
    const first = await deliverNeedsYou(deps);
    expect(first.failed).toBe(1);
    expect(web).toHaveLength(1);
    expect(apns.requests).toHaveLength(1);
    await tdb.pool.query('UPDATE outbox SET available_at = NULL');
    const second = await drainOutboxOnce(data, notifyHandlers(deps));
    expect(second.failed).toBe(0);
    expect(web).toHaveLength(1);
    expect(apns.requests).toHaveLength(2);
    const sentTo = await tdb.pool.query<{ push_sent_to: string[] }>(
      "SELECT push_sent_to FROM notifications WHERE channel = 'push'",
    );
    expect(sentTo.rows[0]?.push_sent_to.sort()).toEqual([webId, phoneId].sort());
  });

  it('the same holds for an Android phone', async () => {
    const web: string[] = [];
    const fcm = fakeFcmTransport();
    await addWeb(user);
    await addNative(user, 'fcm', await addPairing(user));
    fcm.script({ status: 503, body: { error: { details: [{ errorCode: 'UNAVAILABLE' }] } } });
    const deps = depsWith(web, fakeApnsTransport(), fcm);
    expect((await deliverNeedsYou(deps)).failed).toBe(1);
    await tdb.pool.query('UPDATE outbox SET available_at = NULL');
    expect((await drainOutboxOnce(data, notifyHandlers(deps))).failed).toBe(0);
    expect(web).toHaveLength(1);
    expect(fcm.requests).toHaveLength(2);
  });

  it('a token the provider reports gone is deleted, and a rejected one is kept', async () => {
    const apns = fakeApnsTransport();
    const gone = await addNative(user, 'apns', await addPairing(user));
    const kept = await addNative(user, 'fcm', await addPairing(user));
    apns.script({ status: 410, reason: 'Unregistered' });
    const fcm = fakeFcmTransport();
    fcm.script({ status: 400, body: { error: { details: [{ errorCode: 'INVALID_ARGUMENT' }] } } });
    const deps = depsWith([], apns, fcm);
    expect((await deliverNeedsYou(deps)).failed).toBe(0);
    const left = await tdb.pool.query<{ id: string }>('SELECT id FROM push_subscriptions');
    expect(left.rows.map((r) => r.id)).toEqual([kept]);
    expect(gone).not.toBe(kept);
    // The deletion is audited with the id and the provider, never the token.
    const audit = await tdb.pool.query<{ action: string; target_id: string; reason: string }>(
      "SELECT action, target_id, reason FROM audit_events WHERE action = 'notify.push_gone'",
    );
    expect(audit.rows).toEqual([
      { action: 'notify.push_gone', target_id: gone, reason: 'push_apns' },
    ]);
  });

  const setFlag = (key: string, value: unknown) =>
    tdb.pool.query(
      `INSERT INTO feature_flags (key, default_value) VALUES ($1, $2::jsonb)
       ON CONFLICT (key) DO UPDATE SET default_value = EXCLUDED.default_value`,
      [key, JSON.stringify(value)],
    );

  it('the notify.native_push.kill switch stops phones and leaves web push alone', async () => {
    const web: string[] = [];
    const apns = fakeApnsTransport();
    await addWeb(user);
    await addNative(user, 'apns', await addPairing(user));
    try {
      await setFlag('notify.native_push.kill', true);
      expect((await deliverNeedsYou(depsWith(web, apns))).failed).toBe(0);
      expect(web).toHaveLength(1);
      expect(apns.requests).toHaveLength(0);
      await setFlag('notify.native_push.kill', false);
      expect(await createNativePushEnabled(data)()).toBe(true);
      expect((await deliverNeedsYou(depsWith(web, apns))).failed).toBe(0);
      expect(apns.requests).toHaveLength(1);
    } finally {
      await tdb.pool.query("DELETE FROM feature_flags WHERE key = 'notify.native_push.kill'");
    }
  });

  it('a malformed pairings floor sends nothing: the loader fails and the event retries', async () => {
    const web: string[] = [];
    const apns = fakeApnsTransport();
    await addWeb(user);
    await addNative(user, 'apns', await addPairing(user));
    try {
      await setFlag('pairings.not_before', 'not a time');
      await expect(loader()(user)).rejects.toThrow();
      expect((await deliverNeedsYou(depsWith(web, apns))).failed).toBe(1);
      expect(web).toHaveLength(0);
      expect(apns.requests).toHaveLength(0);
    } finally {
      await tdb.pool.query("DELETE FROM feature_flags WHERE key = 'pairings.not_before'");
    }
  });

  it('a phone whose pairing was revoked gets nothing', async () => {
    const apns = fakeApnsTransport();
    await addNative(user, 'apns', await addPairing(user, { revoked: true }));
    expect((await deliverNeedsYou(depsWith([], apns))).failed).toBe(0);
    expect(apns.requests).toHaveLength(0);
  });
});

import { generateKeyPairSync } from 'node:crypto';
const PEM = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({
  type: 'pkcs8',
  format: 'pem',
});
