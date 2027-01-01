/**
 * T-1016 section 6, real Postgres 16: the notice that employers' replies are held. One account email
 * whose words are read when it is sent, listing senders in a form nothing can follow; the rows are then
 * marked told, and a second drain says nothing.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { enqueueOutbox, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { originIt } from '@autopilot/observability/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runHeldNotice } from './held-notice-job.js';
import { drainOutboxOnce } from '../workflows/dispatcher.js';
import { notifyHandlers, type NotifyDeps } from './deliver.js';
import { MemoryEmailSender, MemoryPushSender } from './senders.js';

const it = originIt(vitestIt);
describe.skipIf(DATABASE_URL === undefined)('T-1016 the mail_held notice', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let mail: MemoryEmailSender;
  let deps: NotifyDeps;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    mail = new MemoryEmailSender();
    deps = {
      data,
      email: mail,
      push: new MemoryPushSender(),
      now: () => new Date('2027-01-05T10:00:00Z'),
    };
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  async function heldFor(domains: readonly (string | null)[], reason = 'spam') {
    const user = randomUUID();
    const [id, hash] = [randomUUID(), randomBytes(32).toString('hex')];
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${user}`,
      `p-${user}@example.test`,
    ]);
    await tdb.pool.query("INSERT INTO mail_address_hashes VALUES (decode($1, 'hex'))", [hash]);
    await tdb.pool.query(
      `INSERT INTO mail_addresses (id, user_id, way, domain, enc_address, address_hash)
       VALUES ($1, $2, 'application', 'replies.example', '\\x01', decode($3, 'hex'))`,
      [id, user, hash],
    );
    for (const d of domains) {
      const e = await tdb.pool.query<{ id: string }>(
        `INSERT INTO email_events (user_id, source, message_key, sender_domain, category, action_taken, dry_run, received_at)
         VALUES ($1, 'address', decode($2, 'hex'), $3, 'other', 'none', false, now()) RETURNING id`,
        [user, randomBytes(32).toString('hex'), d],
      );
      await tdb.pool.query(
        `INSERT INTO inbound_messages (user_id, email_event_id, mail_address_id, state, held_reason, object_key)
         VALUES ($1, $2, $3, 'held', $5, $4)`,
        [user, e.rows[0]?.id, id, randomUUID(), reason],
      );
    }
    return user;
  }
  const enqueue = (user: string) =>
    data.withUserTx(user, (tx) =>
      enqueueOutbox(tx, {
        trace: testTraceOrigin(),
        userId: user,
        topic: 'notify.mail_held',
        idempotencyKey: `mail_held:${user}:${randomUUID()}`,
        payload: { userId: user },
      }),
    );

  it('T-1016: one email lists the senders as acme[.]com, and the rows are told once', async () => {
    const user = await heldFor(['acme.example', 'xn--bcher-kva.example', null]);
    const before = mail.sent.length;
    await enqueue(user);
    await drainOutboxOnce(data, notifyHandlers(deps));
    expect(mail.sent.length).toBe(before + 1);
    const m = mail.sent[mail.sent.length - 1];
    const text = JSON.stringify(m);
    expect(text).toContain('acme[.]example');
    expect(text).toContain('xn--bcher-kva[.]example');
    expect(text).toContain('a sender');
    expect(text).not.toMatch(/https?:\/\/acme|@acme/u);
    const told = await tdb.pool.query<{ told_by: string }>(
      'SELECT told_by FROM inbound_messages WHERE user_id = $1',
      [user],
    );
    expect(told.rows.map((r) => r.told_by)).toEqual(['email', 'email', 'email']);
    await enqueue(user);
    await drainOutboxOnce(data, notifyHandlers(deps));
    expect(mail.sent.length).toBe(before + 1);
  });

  it('T-1016: the daily job queues once a day at 9:00 local, and rejections alone wait for Monday', async () => {
    const spam = await heldFor(['acme.example']);
    const rejects = await heldFor(['acme.example'], 'rejection');
    const at = (iso: string) => ({ data, now: () => new Date(iso) });
    const queuedFor = async (u: string) =>
      Number(
        (
          await tdb.pool.query<{ n: string }>(
            "SELECT count(*) AS n FROM outbox WHERE topic = 'notify.mail_held' AND user_id = $1",
            [u],
          )
        ).rows[0]?.n,
      );
    // Tuesday 08:30 UTC: too early for everybody.
    await runHeldNotice(at('2027-01-05T08:30:00Z'));
    expect(await queuedFor(spam)).toBe(0);
    // Tuesday 09:10: the person with spam, not the one with a rejection.
    await runHeldNotice(at('2027-01-05T09:10:00Z'));
    await runHeldNotice(at('2027-01-05T09:20:00Z'));
    expect(await queuedFor(spam)).toBe(1);
    expect(await queuedFor(rejects)).toBe(0);
    // Monday 09:10: the rejection summary goes too.
    await runHeldNotice(at('2027-01-11T09:10:00Z'));
    expect(await queuedFor(rejects)).toBe(1);
  });
});
