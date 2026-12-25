/**
 * T-509 integration (real Postgres 16): AC 1 no duplicate notifications under retries and
 * outbox redelivery, quiet-hour deferral, digest, preferences, S2 hygiene.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomUUID } from 'node:crypto';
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
import { flushDeferred, notifyHandlers, sendDigest, type NotifyDeps } from './deliver.js';
import { MemoryEmailSender, MemoryPushSender } from './senders.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
describe.skipIf(DATABASE_URL === undefined)('T-509 notifications', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const user = randomUUID();
  const email = `person-${randomUUID()}@example.test`;
  let mail: MemoryEmailSender;
  let push: MemoryPushSender;
  let clock: Date;
  let deps: NotifyDeps;
  let appId: string;

  const NOON = new Date('2026-12-19T12:00:00Z');
  const NIGHT = new Date('2026-12-19T23:30:00Z');

  async function enqueue(
    topic: 'notify.needs_you' | 'notify.status_change',
    extra: object,
  ): Promise<string> {
    const key = `test:${randomUUID()}`;
    await data.withUserTx(user, (tx) =>
      enqueueOutbox(tx, {
        trace: testTraceOrigin(),
        userId: user,
        topic,
        idempotencyKey: key,
        payload: { applicationId: appId, userId: user, ...extra },
      }),
    );
    return key;
  }
  const redeliver = (key: string) =>
    tdb.pool.query(
      "UPDATE outbox SET status = 'pending', available_at = NULL WHERE idempotency_key = $1",
      [key],
    );
  const makeAvailable = () => tdb.pool.query('UPDATE outbox SET available_at = NULL');
  const drain = () => drainOutboxOnce(data, notifyHandlers(deps));
  const setSettings = (values: { prefs?: object; quiet?: object; tz?: string }) =>
    tdb.pool.query(
      `INSERT INTO user_settings (user_id, timezone, notification_prefs, quiet_hours) VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id) DO UPDATE SET timezone = $2, notification_prefs = $3, quiet_hours = $4`,
      [user, values.tz ?? 'UTC', values.prefs ?? null, values.quiet ?? null],
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${user}`,
      email,
    ]);
    appId = await seedApplication(tdb.pool, { userId: user, state: 'needs_you' });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    mail = new MemoryEmailSender();
    push = new MemoryPushSender();
    clock = NOON;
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
    await tdb.pool.query('DELETE FROM notifications');
    await setSettings({});
  });

  it('sends once per channel and never twice when the outbox redelivers (AC 1)', async () => {
    const key = await enqueue('notify.needs_you', { reason: 'missing_answer' });
    await drain();
    expect(mail.sent).toHaveLength(1);
    expect(push.sent).toHaveLength(1);
    for (let i = 0; i < 3; i++) {
      await redeliver(key);
      await drain();
    }
    expect(mail.sent).toHaveLength(1);
    expect(push.sent).toHaveLength(1);
    const { rows } = await tdb.pool.query<{ channel: string; sent_at: Date | null }>(
      'SELECT channel, sent_at FROM notifications ORDER BY channel',
    );
    expect(rows.map((r) => r.channel)).toEqual(['email', 'push']);
    expect(rows.every((r) => r.sent_at !== null)).toBe(true);
  });

  it('export ready: email only, to the account address, even with every pref off (T-210)', async () => {
    await setSettings({
      prefs: { kinds: { needs_you: { email: false, push: false }, digest: { email: false } } },
    });
    const exportId = randomUUID();
    const key = `export_ready:${exportId}`;
    await data.withUserTx(user, (tx) =>
      enqueueOutbox(tx, {
        trace: testTraceOrigin(),
        userId: user,
        topic: 'notify.export_ready',
        idempotencyKey: key,
        payload: { exportId, userId: user },
      }),
    );
    await drain();
    await redeliver(key);
    await drain();
    expect(push.sent).toHaveLength(0);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]).toMatchObject({ to: email, link: '/settings/privacy' });
    expect(mail.sent[0]?.text).not.toContain(exportId);
  });

  it('retries a failed transport exactly once more and then stops', async () => {
    mail.failNext = 1;
    const key = await enqueue('notify.needs_you', { reason: 'missing_answer' });
    const first = await drain();
    expect(first.failed).toBe(1);
    expect(mail.sent).toHaveLength(0);
    await makeAvailable();
    const second = await drain();
    expect(second.failed).toBe(0);
    expect(mail.sent).toHaveLength(1);
    await redeliver(key);
    await drain();
    expect(mail.sent).toHaveLength(1);
    expect(push.sent).toHaveLength(1);
  });

  it('defers non-urgent kinds during quiet hours and flushes them once afterwards', async () => {
    clock = NIGHT;
    await enqueue('notify.needs_you', { reason: 'missing_answer' });
    await drain();
    expect(mail.sent).toHaveLength(0);
    expect(await flushDeferred(deps, user)).toBe(0);
    clock = new Date('2026-12-20T07:05:00Z');
    expect(await flushDeferred(deps, user)).toBe(2);
    expect(mail.sent).toHaveLength(1);
    expect(await flushDeferred(deps, user)).toBe(0);
    expect(mail.sent).toHaveLength(1);
  });

  it('delivers interview alerts during quiet hours', async () => {
    clock = NIGHT;
    await enqueue('notify.status_change', { toState: 'interview_requested' });
    await drain();
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]?.subject).toBe('Interview update');
  });

  it('honours preferences and ignores noisy state changes', async () => {
    await enqueue('notify.status_change', { toState: 'drafting' });
    await enqueue('notify.status_change', { toState: 'submitted' });
    await drain();
    expect(mail.sent).toHaveLength(0); // status_change is off by default
    await setSettings({ prefs: { kinds: { status_change: { email: true } } } });
    await enqueue('notify.status_change', { toState: 'submitted' });
    await enqueue('notify.status_change', { toState: 'drafting' });
    await drain();
    expect(mail.sent).toHaveLength(1);
    await setSettings({ prefs: { kinds: { needs_you: { email: false, push: false } } } });
    await enqueue('notify.needs_you', { reason: 'missing_answer' });
    await drain();
    expect(mail.sent).toHaveLength(1);
  });

  it('sends the digest once per local day, only when something changed', async () => {
    clock = new Date('2026-12-19T08:10:00Z');
    expect(await sendDigest(deps, user)).toBe('sent');
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]?.text).toContain('needs you: 1');
    expect(await sendDigest(deps, user)).toBe('sent');
    expect(mail.sent).toHaveLength(1);
    clock = new Date('2026-12-19T13:00:00Z');
    expect(await sendDigest(deps, user)).toBe('skipped');
    // Relative to the fake clock, not the wall clock: the test date is fixed.
    await tdb.pool.query("UPDATE applications SET state_changed_at = '2026-12-16T08:10:00Z'");
    clock = new Date('2026-12-20T08:10:00Z');
    expect(await sendDigest(deps, user)).toBe('skipped');
  });

  it('sends nothing to a disabled account', async () => {
    await tdb.pool.query("UPDATE users SET status = 'disabled' WHERE id = $1", [user]);
    try {
      await enqueue('notify.needs_you', { reason: 'missing_answer' });
      await drain();
      expect(mail.sent).toHaveLength(0);
    } finally {
      await tdb.pool.query("UPDATE users SET status = 'active' WHERE id = $1", [user]);
    }
  });

  it('keeps S2 values out of bodies and out of the notifications table (T-005 S1)', async () => {
    await enqueue('notify.needs_you', { reason: 'knockout_question' });
    await drain();
    const m = mail.sent[0];
    expect(m?.to).toBe(email);
    expect(`${m?.subject}\n${m?.text}`).not.toContain(email);
    const { rows } = await tdb.pool.query<{ payload: unknown }>(
      'SELECT payload FROM notifications',
    );
    expect(JSON.stringify(rows)).not.toContain(email);
  });
});
