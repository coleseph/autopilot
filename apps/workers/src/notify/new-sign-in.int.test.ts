/**
 * T-510 CO-21 (docs/design/T-510-new-device.md D4, D5, D6), real Postgres 16: the new-device notice
 * is an urgent account email (sent through quiet hours, cannot be turned off), and the delayed
 * summary reports the devices the hourly cap held back, once.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { enqueueOutbox, recordSignInDevice, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import { drainOutboxOnce } from '../workflows/dispatcher.js';
import { notifyHandlers, type NotifyDeps } from './deliver.js';
import { MemoryEmailSender, MemoryPushSender } from './senders.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
describe.skipIf(DATABASE_URL === undefined)('T-510 CO-21 new-device notice delivery', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let mail: MemoryEmailSender;
  let push: MemoryPushSender;
  let deps: NotifyDeps;
  let user: string;
  let email: string;
  /** 23:30 UTC: inside the default quiet hours. */
  const NIGHT = new Date('2026-12-19T23:30:00Z');
  let clock = NIGHT;

  const drain = () => drainOutboxOnce(data, notifyHandlers(deps));

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    user = randomUUID();
    email = `person-${randomUUID()}@example.test`;
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${user}`,
      email,
    ]);
    mail = new MemoryEmailSender();
    push = new MemoryPushSender();
    clock = NIGHT;
    deps = {
      data,
      email: mail,
      push,
      now: () => clock,
      pushTargets: () =>
        Promise.resolve([
          {
            provider: 'webpush',
            endpoint: 'https://push.example.test/e',
            p256dh: 'k',
            authSecret: 's',
          },
        ]),
    };
    await tdb.pool.query('DELETE FROM outbox');
  });

  it('T-510: test for CO-21 emails a new sign-in at once, through quiet hours and opt-outs, with no IP and a bare link', async () => {
    // A stored opt-out for every kind must not silence an account kind.
    await tdb.pool.query(
      `INSERT INTO user_settings (user_id, notification_prefs) VALUES ($1, $2)`,
      [user, { kinds: { needs_you: { email: false, push: false } } }],
    );
    await data.withUserTx(user, (tx) =>
      enqueueOutbox(tx, {
        trace: testTraceOrigin(),
        userId: user,
        topic: 'notify.new_sign_in',
        idempotencyKey: `new_sign_in:${user}:${randomUUID()}`,
        payload: {
          userId: user,
          browser: 'chrome',
          os: 'windows',
          signedInAtMs: NIGHT.getTime(),
          others: 2,
        },
      }),
    );
    await drain();
    expect(mail.sent).toHaveLength(1);
    const [m] = mail.sent;
    expect(m?.to).toBe(email);
    expect(m?.subject).toBe('New sign-in to your Autopilot account');
    expect(m?.text).toContain('Someone signed in on Chrome on Windows (and 2 other new sign-ins).');
    expect(m?.text).toContain('Autopilot will never ask for your password or a code by email.');
    expect(m?.text).not.toMatch(/\d{1,3}\.\d{1,3}\.\d{1,3}/);
    expect(m?.link).toBe('/settings/security');
    expect(m?.link).not.toMatch(/[?#]/);
    expect(push.sent).toHaveLength(0);
  });

  async function holdDevices(n: number): Promise<void> {
    await data.withUserTx(user, async (tx) => {
      // Five notices fill the hour; the rest are held.
      for (let i = 0; i < 5 + n; i++) {
        const out = await recordSignInDevice(tx, {
          userId: user,
          deviceHash: randomBytes(32),
          signUp: false,
          now: new Date(NIGHT.getTime() - 30 * 60_000 + i * 1000),
        });
        if (i >= 5) expect(out.kind).toBe('held');
      }
    });
  }
  const enqueueSummary = (key: string) =>
    data.withUserTx(user, (tx) =>
      enqueueOutbox(tx, {
        trace: testTraceOrigin(),
        userId: user,
        topic: 'notify.new_sign_in_summary',
        idempotencyKey: key,
        payload: { userId: user },
      }),
    );
  const held = async () =>
    Number(
      (
        await tdb.pool.query<{ n: string }>(
          'SELECT count(*) AS n FROM known_devices WHERE user_id = $1 AND notified_at IS NULL',
          [user],
        )
      ).rows[0]?.n,
    );

  it('T-510: test for CO-21 summarises held devices once and then sends nothing', async () => {
    await holdDevices(2);
    expect(await held()).toBe(2);
    await enqueueSummary(`new_sign_in:summary:${user}:1`);
    await drain();
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]?.text).toContain('Someone signed in from 2 new browsers in the last hour.');
    expect(await held()).toBe(0);
    await enqueueSummary(`new_sign_in:summary:${user}:2`);
    await drain();
    expect(mail.sent).toHaveLength(1);
  });

  it('keeps the devices held when the summary email fails, and reports them on the retry', async () => {
    await holdDevices(1);
    await enqueueSummary(`new_sign_in:summary:${user}:retry`);
    mail.failNext = 1;
    await drain();
    expect(mail.sent).toHaveLength(0);
    expect(await held()).toBe(1);
    await tdb.pool.query("UPDATE outbox SET available_at = NULL WHERE status = 'pending'");
    await drain();
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]?.text).toContain('from a new browser');
    expect(await held()).toBe(0);
  });
});
