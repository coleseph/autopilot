/**
 * T-717 part 3 (real Postgres 16): the worker opens push auth secrets under the notify key and the
 * subscription's own context, skips what does not open, deletes subscriptions the push service
 * reports gone, and delivers a needs_you notification to every device once.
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
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import { drainOutboxOnce } from '../workflows/dispatcher.js';
import { notifyHandlers, type NotifyDeps } from './deliver.js';
import { createPushGone, createPushTargetLoader, createWebPushSender } from './push.js';
import { MemoryEmailSender, type WebPushTarget } from './senders.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const EP = (n: number) => `https://fcm.googleapis.com/fcm/send/device-${String(n)}`;

describe.skipIf(DATABASE_URL === undefined)('T-717 push targets and delivery', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const kms = new LocalKms();
  const notifyKey = kms.createKey();
  const user = randomUUID();
  const other = randomUUID();
  let appId: string;

  const seal = async (owner: string, id: string, auth: Buffer, forUser = owner) =>
    Buffer.from(
      await kms.encrypt(notifyKey, auth, {
        user_id: forUser,
        subscription_id: id,
        purpose: 'push',
      }),
    );
  async function addSub(
    owner: string,
    n: number,
    opts: { endpoint?: string; sealedFor?: string } = {},
  ) {
    const id = randomUUID();
    const auth = Buffer.from(`auth-secret-${String(n).padStart(4, '0')}`);
    await tdb.pool.query(
      'INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, enc_auth_secret) VALUES ($1, $2, $3, $4, $5)',
      [
        id,
        owner,
        opts.endpoint ?? EP(n),
        `p256dh-${String(n)}`,
        await seal(owner, id, auth, opts.sealedFor),
      ],
    );
    return { id, auth: auth.toString('base64url') };
  }
  const loader = () => createPushTargetLoader({ data, kms, notifyKeyId: notifyKey });

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    for (const id of [user, other]) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${id}`,
        `${id}@example.test`,
      ]);
    }
    appId = await seedApplication(tdb.pool, { userId: user, state: 'needs_you' });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    await tdb.pool.query('DELETE FROM push_subscriptions');
    await tdb.pool.query('DELETE FROM outbox');
    await tdb.pool.query('DELETE FROM notifications');
  });

  it('opens each secret with its own context and returns only the caller’s devices', async () => {
    const a = await addSub(user, 1);
    const b = await addSub(user, 2);
    await addSub(other, 3);
    const targets = await loader()(user);
    const web = targets.filter((t): t is WebPushTarget => t.provider === 'webpush');
    // The filter above must not hide a native target.
    expect(web).toHaveLength(targets.length);
    expect(web.map((t) => [t.subscriptionId, t.authSecret])).toEqual([
      [a.id, a.auth],
      [b.id, b.auth],
    ]);
    expect(web.every((t) => t.endpoint.startsWith('https://fcm.googleapis.com/'))).toBe(true);
  });

  it('skips a secret sealed for another user, and reports it', async () => {
    const good = await addSub(user, 1);
    await addSub(user, 2, { sealedFor: other });
    let skipped = 0;
    const targets = await createPushTargetLoader({
      data,
      kms,
      notifyKeyId: notifyKey,
      onSkipped: (n) => {
        skipped = n;
      },
    })(user);
    expect(targets.map((t) => t.subscriptionId)).toEqual([good.id]);
    expect(skipped).toBe(1);
  });

  it('hands on a no-longer-allowed endpoint without decrypting it, so the sender drops it', async () => {
    const bad = await addSub(user, 1, { endpoint: 'https://internal.example.test/hook' });
    const [t] = await loader()(user);
    if (t?.provider !== 'webpush') throw new Error('expected one web target');
    expect(t.subscriptionId).toBe(bad.id);
    expect(t.authSecret).toBe('');
    expect(
      await createWebPushSender(() => Promise.reject(new Error('must not send'))).send(t, {
        title: 'x',
        body: 'y',
        link: '/',
        idempotencyKey: 'k',
      }),
    ).toBe('gone');
  });

  it('delivers needs_you to every device once, and deletes a device the service reports gone', async () => {
    const live = await addSub(user, 1);
    const dead = await addSub(user, 2);
    const seen: string[] = [];
    const deps: NotifyDeps = {
      data,
      email: new MemoryEmailSender(),
      push: createWebPushSender((target) => {
        seen.push(target.endpoint);
        return target.endpoint === EP(2)
          ? Promise.reject(Object.assign(new Error('gone'), { statusCode: 410 }))
          : Promise.resolve();
      }),
      pushTargets: loader(),
      pushGone: createPushGone(data),
      // Midday UTC: the default quiet hours (22:00-07:00, no timezone set) would defer the push
      // and fail this test whenever CI runs at night.
      now: () => new Date('2026-06-15T12:00:00Z'),
    };
    const key = `test:${randomUUID()}`;
    await data.withUserTx(user, (tx) =>
      enqueueOutbox(tx, {
        trace: testTraceOrigin(),
        userId: user,
        topic: 'notify.needs_you',
        idempotencyKey: key,
        payload: { applicationId: appId, userId: user, reason: 'missing_answer' } as never,
      }),
    );
    await drainOutboxOnce(data, notifyHandlers(deps));
    expect(seen.sort()).toEqual([EP(1), EP(2)]);
    const left = await tdb.pool.query<{ id: string }>('SELECT id FROM push_subscriptions');
    expect(left.rows.map((r) => r.id)).toEqual([live.id]);
    expect(dead.id).not.toBe(live.id);
  });

  it('createPushGone only deletes the caller’s own row', async () => {
    const theirs = await addSub(other, 9);
    await createPushGone(data)(user, {
      provider: 'webpush',
      subscriptionId: theirs.id,
      endpoint: EP(9),
      p256dh: 'p',
      authSecret: '',
    });
    expect(
      (await tdb.pool.query('SELECT 1 FROM push_subscriptions WHERE id = $1', [theirs.id]))
        .rowCount,
    ).toBe(1);
  });
});
