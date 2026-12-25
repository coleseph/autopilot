/**
 * T-717 part 2 integration (real Postgres 16): the suppression check before every send, the
 * unsubscribe token on each email, "within one send" after a redeem (AC 2), and the SES event
 * loop (AC 3).
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  enqueueOutbox,
  redeemUnsubscribe,
  type DataAccess,
  type Hmac,
  type NotifyKind,
} from '@autopilot/db';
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
import { handleSesEvent, parseSesEvent, pollEventsOnce, type QueueLike } from './events.js';
import { addressHashes, tokenHash, TOKEN_PATTERN, type NotifyKey } from './hash.js';
import {
  MemoryEmailSender,
  MemoryPushSender,
  PermanentSendError,
  SenderUnavailableError,
} from './senders.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
describe.skipIf(DATABASE_URL === undefined)('T-717 suppression and unsubscribe', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const user = randomUUID();
  const address = `Person-${randomUUID()}@Example.TEST`;
  const keys: NotifyKey[] = [
    { version: 1, key: new Uint8Array(randomBytes(32)) },
    { version: 2, key: new Uint8Array(randomBytes(32)) },
  ];
  let mail: MemoryEmailSender;
  let deps: NotifyDeps;
  let appId: string;

  async function enqueue(): Promise<void> {
    await data.withUserTx(user, (tx) =>
      enqueueOutbox(tx, {
        trace: testTraceOrigin(),
        userId: user,
        topic: 'notify.needs_you',
        idempotencyKey: `test:${randomUUID()}`,
        payload: { applicationId: appId, userId: user, reason: 'missing_answer' } as never,
      }),
    );
  }
  const drain = () => drainOutboxOnce(data, notifyHandlers(deps));
  const redeemAsApi = (hash: Uint8Array, kind: NotifyKind | 'all'): Promise<void> =>
    data.withSystemTx(
      { scope: 'notification_unsubscribe', reason: 'test redeem', trace: testTraceOrigin() },
      (tx) => redeemUnsubscribe(tx, hash as Hmac, kind),
    );
  const bounce = (type: 'Permanent' | 'Transient', to = address, id = 'ses-msg-1') =>
    parseSesEvent(
      JSON.stringify({
        eventType: 'Bounce',
        mail: { messageId: id },
        bounce: { bounceType: type, bouncedRecipients: [{ emailAddress: to }] },
      }),
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${user}`,
      address,
    ]);
    appId = await seedApplication(tdb.pool, { userId: user, state: 'needs_you' });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    mail = new MemoryEmailSender();
    deps = {
      data,
      email: mail,
      push: new MemoryPushSender(),
      notifyKeys: keys,
      now: () => new Date('2026-12-19T12:00:00Z'),
    };
    await tdb.pool.query('DELETE FROM outbox');
    await tdb.pool.query('DELETE FROM notifications');
    await tdb.pool.query('DELETE FROM email_suppressions');
    await tdb.pool.query('DELETE FROM email_soft_bounces');
    await tdb.pool.query('DELETE FROM notification_unsubscribe_tokens');
    await tdb.pool.query('DELETE FROM user_settings');
  });

  it('puts the same opaque token on every email, 43 base64url characters', async () => {
    await enqueue();
    await drain();
    await tdb.pool.query('DELETE FROM notifications');
    await enqueue();
    await drain();
    expect(mail.sent).toHaveLength(2);
    const [first, second] = mail.sent;
    expect(first?.unsubscribeToken).toMatch(TOKEN_PATTERN);
    expect(second?.unsubscribeToken).toBe(first?.unsubscribeToken);
    const { rows } = await tdb.pool.query<{ token_hash: Buffer }>(
      'SELECT token_hash FROM notification_unsubscribe_tokens',
    );
    expect(rows).toHaveLength(1);
    expect(
      rows[0]?.token_hash.equals(
        Buffer.from(tokenHash(keys[1] as NotifyKey, first?.unsubscribeToken ?? '')),
      ),
    ).toBe(true);
  });

  it('sends no email after the unsubscribe link is redeemed (AC 2: within one send)', async () => {
    await enqueue();
    await drain();
    expect(mail.sent).toHaveLength(1);
    const token = mail.sent[0]?.unsubscribeToken ?? '';
    await redeemAsApi(tokenHash(keys[1] as NotifyKey, token), 'needs_you');
    await enqueue();
    await drain();
    expect(mail.sent).toHaveLength(1);
    const { rows } = await tdb.pool.query<{ actor: string; action: string }>(
      "SELECT actor, action FROM audit_events WHERE action = 'notify.unsubscribed'",
    );
    expect(rows).toEqual([{ actor: 'link', action: 'notify.unsubscribed' }]);
  });

  it('never calls the sender for a suppressed address, whatever its case, and marks the row', async () => {
    await handleSesEvent({ data, keys }, bounce('Permanent', `  ${address.toLowerCase()} `));
    await enqueue();
    await drain();
    expect(mail.sent).toHaveLength(0);
    const { rows } = await tdb.pool.query<{ payload: { suppressed?: boolean } }>(
      "SELECT payload FROM notifications WHERE channel = 'email'",
    );
    expect(rows[0]?.payload.suppressed).toBe(true);
  });

  it('still honours a suppression made under an older key version after a rotation', async () => {
    const oldHash = addressHashes([keys[0] as NotifyKey], address)[0]?.hash as Uint8Array;
    await tdb.pool.query(
      "INSERT INTO email_suppressions (address_hash, reason, key_version) VALUES ($1, 'complaint', 1)",
      [Buffer.from(oldHash)],
    );
    await enqueue();
    await drain();
    expect(mail.sent).toHaveLength(0);
  });

  it('fails closed: a failing suppression check rolls the claim back and sends nothing', async () => {
    await tdb.pool.query('ALTER TABLE email_suppressions RENAME TO email_suppressions_x');
    try {
      await enqueue();
      await drain();
      expect(mail.sent).toHaveLength(0);
      const { rows } = await tdb.pool.query(
        "SELECT 1 FROM notifications WHERE channel = 'email' AND sent_at IS NOT NULL",
      );
      expect(rows).toHaveLength(0);
    } finally {
      await tdb.pool.query('ALTER TABLE email_suppressions_x RENAME TO email_suppressions');
    }
  });

  it('keeps the claim after a permanent refusal, so the outbox does not retry it', async () => {
    let calls = 0;
    deps = {
      ...deps,
      email: {
        send: () => {
          calls += 1;
          return Promise.reject(new PermanentSendError('refused', 'MessageRejected'));
        },
      },
    };
    await enqueue();
    await drain();
    await tdb.pool.query("UPDATE outbox SET status = 'pending', available_at = NULL");
    await drain();
    expect(calls).toBe(1);
  });

  it('releases the claim, retries and logs an alarm event when SES is paused', async () => {
    let paused = true;
    const logged: unknown[] = [];
    deps = {
      ...deps,
      log: { error: (...args: unknown[]) => logged.push(args) } as never,
      email: {
        send: (m) => {
          if (paused)
            return Promise.reject(new SenderUnavailableError('paused', 'SendingPausedException'));
          mail.sent.push(m);
          return Promise.resolve();
        },
      },
    };
    await enqueue();
    await drain();
    expect(mail.sent).toHaveLength(0);
    expect(JSON.stringify(logged)).toContain('notify.sender_unavailable');
    const claimed = await tdb.pool.query(
      "SELECT 1 FROM notifications WHERE channel = 'email' AND sent_at IS NOT NULL",
    );
    expect(claimed.rows).toHaveLength(0);
    paused = false;
    await tdb.pool.query("UPDATE outbox SET status = 'pending', available_at = NULL");
    await drain();
    expect(mail.sent).toHaveLength(1);
  });

  it('suppresses on a complaint and counts soft bounces, three in a week suppress', async () => {
    const complaint = parseSesEvent(
      JSON.stringify({
        Message: JSON.stringify({
          eventType: 'Complaint',
          mail: { messageId: 'm2' },
          complaint: { complainedRecipients: [{ emailAddress: 'c@example.test' }] },
        }),
      }),
    );
    expect(await handleSesEvent({ data, keys }, complaint)).toEqual(['complaint']);
    const outcomes = [];
    for (let i = 0; i < 3; i++)
      outcomes.push(
        ...(await handleSesEvent({ data, keys }, bounce('Transient', 's@example.test', `m-${i}`))),
      );
    // A redelivery of the third message adds nothing (still one suppression, no extra count).
    await handleSesEvent({ data, keys }, bounce('Transient', 's@example.test', 'm-2'));
    expect(outcomes).toEqual(['soft_bounce', 'soft_bounce', 'soft_bounce_suppressed']);
    const { rows } = await tdb.pool.query<{ reason: string }>(
      'SELECT reason FROM email_suppressions ORDER BY reason',
    );
    expect(rows.map((r) => r.reason)).toEqual(['complaint', 'soft_bounce_repeat']);
    const audit = await tdb.pool.query<{ reason: string; target_id: string | null }>(
      "SELECT reason, target_id FROM audit_events WHERE action = 'notify.suppressed' ORDER BY reason",
    );
    expect(audit.rows.every((r) => r.target_id === null)).toBe(true);
    expect(audit.rows.map((r) => r.reason)).toEqual(
      expect.arrayContaining(['complaint', 'soft_bounce_repeat']),
    );
    expect(JSON.stringify(audit.rows)).not.toContain('example.test');
  });

  it('ignores delivery events, deletes a message only after it commits, and leaves bad ones', async () => {
    const deleted: string[] = [];
    const queue: QueueLike = {
      receive: () =>
        Promise.resolve([
          { id: 'a', body: JSON.stringify({ eventType: 'Delivery' }) },
          { id: 'b', body: 'not json' },
          { id: 'c', body: JSON.stringify(bounce('Permanent', 'p@example.test')) },
        ]),
      delete: (id) => {
        deleted.push(id);
        return Promise.resolve();
      },
    };
    expect(await pollEventsOnce({ data, keys }, queue)).toBe(2);
    expect(deleted).toEqual(['a', 'c']);
  });
});
