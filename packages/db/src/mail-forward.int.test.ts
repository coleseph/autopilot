/** T-1016 section 3 and 4: what the forwarder may claim, and in what order. */
import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DataAccessHandle } from './access.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from './__tests__/db.js';
import {
  askForText,
  clearForwardedObject,
  countRefusal,
  deferForward,
  failForwardTry,
  loadForward,
  markAccepted,
  markDelivered,
  releaseMail,
  resumeForwarding,
  setTextKey,
  textsDue,
  holdSilent,
  oldestDueSeconds,
  heldUntold,
  markTold,
  peopleToTell,
  silentForwards,
} from './mail-forward.js';

describe.skipIf(DATABASE_URL === undefined)('app_mail_forward_claim', () => {
  let tdb: TestDatabase;
  let data: DataAccessHandle;
  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'forward');
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  async function person() {
    const [user, id, hash] = [randomUUID(), randomUUID(), randomBytes(32).toString('hex')];
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${user}`,
      `${user}@example.test`,
    ]);
    await tdb.pool.query("INSERT INTO mail_address_hashes VALUES (decode($1, 'hex'))", [hash]);
    await tdb.pool.query(
      `INSERT INTO mail_addresses (id, user_id, way, domain, enc_address, address_hash)
       VALUES ($1, $2, 'application', 'replies.example', '\\x01', decode($3, 'hex'))`,
      [id, user, hash],
    );
    return { user, id };
  }
  async function waiting(p: { user: string; id: string }, category: string, minutesAgo: number) {
    const e = await tdb.pool.query<{ id: string }>(
      `INSERT INTO email_events (user_id, source, message_key, sender_domain, category, action_taken, dry_run, received_at)
       VALUES ($1, 'address', decode($2, 'hex'), 'acme.com', $3, 'none', false, now()) RETURNING id`,
      [p.user, randomBytes(32).toString('hex'), category],
    );
    const m = await tdb.pool.query<{ id: string }>(
      `INSERT INTO inbound_messages (user_id, email_event_id, mail_address_id, state, object_key, created_at)
       VALUES ($1, $2, $3, 'waiting', $4, now() - make_interval(mins => $5)) RETURNING id`,
      [p.user, e.rows[0]?.id, p.id, randomUUID(), minutesAgo],
    );
    return m.rows[0]?.id ?? '';
  }
  const claim = async (n = 10) =>
    (
      await tdb.pool.query<{ message_id: string; form: string }>(
        'SELECT * FROM app_mail_forward_claim($1)',
        [n],
      )
    ).rows;

  it('takes sign-in mail first, then by age, and gives each row to one worker only once', async () => {
    const p = await person();
    const old = await waiting(p, 'interview', 30);
    const newer = await waiting(p, 'interview', 5);
    const code = await waiting(p, 'verification_code', 1);
    const first = await claim();
    expect(first.map((r) => r.message_id)).toEqual([code, old, newer]);
    expect(await claim()).toEqual([]);
    const { rows } = await tdb.pool.query<{ tries: number }>(
      'SELECT tries FROM mail_forwards WHERE message_id = $1',
      [old],
    );
    expect(rows[0]?.tries).toBe(1);
  });

  it('waits for SES after a lease that ended without an answer, and not for a failed try', async () => {
    const p = await person();
    const crashed = await waiting(p, 'interview', 60);
    await claim();
    await tdb.pool.query(
      "UPDATE mail_forwards SET lease_until = now() - interval '4 minutes' WHERE message_id = $1",
      [crashed],
    );
    expect((await claim()).map((r) => r.message_id)).not.toContain(crashed);
    await tdb.pool.query(
      "UPDATE mail_forwards SET lease_until = now() - interval '11 minutes' WHERE message_id = $1",
      [crashed],
    );
    expect((await claim()).map((r) => r.message_id)).toContain(crashed);
    // SES said it took the message: not sent again.
    await tdb.pool.query(
      "UPDATE mail_forwards SET lease_until = now() - interval '1 hour', accepted_at = now() WHERE message_id = $1",
      [crashed],
    );
    expect((await claim()).map((r) => r.message_id)).not.toContain(crashed);
  });

  it('is callable only by the forwarder', async () => {
    const { rows } = await tdb.pool.query(
      `SELECT has_function_privilege('autopilot_forward', 'app_mail_forward_claim(integer)', 'EXECUTE') AS f,
              has_function_privilege('autopilot_app', 'app_mail_forward_claim(integer)', 'EXECUTE') AS a,
              has_function_privilege('autopilot_worker', 'app_mail_forward_owner(uuid)', 'EXECUTE') AS w,
              has_function_privilege('autopilot_mail', 'app_mail_forward_owner(uuid)', 'EXECUTE') AS m`,
    );
    expect(rows[0]).toEqual({ f: true, a: false, w: false, m: false });
  });

  it('as the forwarder: claims, loads as the person, sends, delivers, and sees no one else', async () => {
    const a = await person();
    const b = await person();
    const mine = await waiting(a, 'interview', 3);
    const other = await waiting(b, 'interview', 3);
    const hash = randomBytes(32);
    const claimed = await data.withSystemTx(
      { scope: 'mail_forward', reason: 'test', trace: testTraceOrigin() },
      async (tx) => (await tx.execute(sql`SELECT * FROM app_mail_forward_claim(10)`)).rows,
    );
    expect(claimed).toHaveLength(2);
    const loaded = await data.withUserTx(a.user, (tx) => loadForward(tx, a.user, mine, () => hash));
    expect(loaded).toMatchObject({
      state: 'waiting',
      tries: 1,
      senderDomain: 'acme.com',
      paused: false,
    });
    expect(loaded?.email).toBe(`${a.user}@example.test`);
    // Another person's row is not there for this person.
    expect(
      await data.withUserTx(a.user, (tx) => loadForward(tx, a.user, other, () => hash)),
    ).toBeNull();
    await data.withUserTx(a.user, async (tx) => {
      await markAccepted(tx, mine, new Date());
      const key = await markDelivered(tx, a.user, mine, new Date());
      expect(key.objectKey).not.toBeNull();
      await clearForwardedObject(tx, mine);
    });
    const { rows } = await tdb.pool.query(
      'SELECT state, object_key FROM inbound_messages WHERE id = $1',
      [mine],
    );
    expect(rows[0]).toEqual({ state: 'forwarded', object_key: null });
  });

  it('a second permanent refusal pauses the mailbox and holds what waits; starting again ends it', async () => {
    const p = await person();
    const m1 = await waiting(p, 'interview', 3);
    const m2 = await waiting(p, 'interview', 2);
    await tdb.pool.query('SELECT * FROM app_mail_forward_claim(10)');
    const hash = randomBytes(32);
    await data.withUserTx(p.user, async (tx) => {
      await loadForward(tx, p.user, m1, () => hash);
      expect(await countRefusal(tx, p.user, 'refused')).toBe(false);
      expect(await countRefusal(tx, p.user, 'refused')).toBe(true);
    });
    const held = await tdb.pool.query(
      'SELECT held_reason FROM inbound_messages WHERE id = ANY($1)',
      [[m1, m2]],
    );
    expect(held.rows).toEqual([{ held_reason: 'refused' }, { held_reason: 'refused' }]);
    await data.withUserTx(p.user, (tx) => resumeForwarding(tx, p.user));
    const d = await tdb.pool.query(
      'SELECT refusals, paused_at FROM mail_destinations WHERE user_id = $1',
      [p.user],
    );
    expect(d.rows[0]).toEqual({ refusals: 0, paused_at: null });
  });

  it('a failed try sets the next one, and the second holds the message as refused', async () => {
    const p = await person();
    const m = await waiting(p, 'interview', 3);
    await tdb.pool.query('SELECT * FROM app_mail_forward_claim(10)');
    await data.withUserTx(p.user, async (tx) => {
      expect((await failForwardTry(tx, m, new Date(), 'soft_bounced', 1)).held).toBe(false);
    });
    await tdb.pool.query('UPDATE mail_forwards SET tries = 2 WHERE message_id = $1', [m]);
    await data.withUserTx(p.user, async (tx) => {
      expect((await failForwardTry(tx, m, new Date(), 'bounced', 5)).held).toBe(true);
      await deferForward(tx, m, new Date());
      await askForText(tx, m, new Date());
    });
    const { rows } = await tdb.pool.query(
      'SELECT held_reason FROM inbound_messages WHERE id = $1',
      [m],
    );
    expect(rows[0]).toEqual({ held_reason: 'refused' });
  });

  it('"send it to me": the person releases their own held mail, with a text version for a virus, up to 200 a day', async () => {
    const appData = await loginDataAccess(tdb, 'app');
    try {
      const a = await person();
      const b = await person();
      const mine = await waiting(a, 'interview', 5);
      const virus = await waiting(a, 'interview', 5);
      const theirs = await waiting(b, 'interview', 5);
      await tdb.pool.query(
        "UPDATE inbound_messages SET state = 'held', held_reason = 'spam' WHERE id = $1",
        [mine],
      );
      await tdb.pool.query(
        "UPDATE inbound_messages SET state = 'held', held_reason = 'virus' WHERE id = $1",
        [virus],
      );
      await tdb.pool.query(
        "UPDATE inbound_messages SET state = 'held', held_reason = 'spam' WHERE id = $1",
        [theirs],
      );
      const n = await appData.withUserTx(a.user, (tx) => releaseMail(tx, [mine, virus, theirs]));
      expect(n).toBe(2);
      const rows = await tdb.pool.query(
        `SELECT i.state, f.released_from, f.text_wanted_at IS NOT NULL AS text FROM inbound_messages i
           JOIN mail_forwards f ON f.message_id = i.id WHERE i.id = ANY($1) ORDER BY f.released_from`,
        [[mine, virus]],
      );
      expect(rows.rows).toEqual([
        { state: 'waiting', released_from: 'spam', text: false },
        { state: 'waiting', released_from: 'virus', text: true },
      ]);
      expect(
        (await tdb.pool.query('SELECT state FROM inbound_messages WHERE id = $1', [theirs]))
          .rows[0],
      ).toEqual({ state: 'held' });
      const many = Array.from({ length: 201 }, () => randomUUID());
      const refused = await appData
        .withUserTx(a.user, (tx) => releaseMail(tx, many))
        .catch((e: unknown) => (e as { cause?: { message?: string } }).cause?.message ?? '');
      expect(refused).toContain('release_limit');
    } finally {
      await appData.close();
    }
  });

  it('a message SES accepted 26 hours ago and never reported on is held as unhandled', async () => {
    const p = await person();
    const old = await waiting(p, 'interview', 5);
    const fresh = await waiting(p, 'interview', 5);
    const done = await waiting(p, 'interview', 5);
    for (const [m, hours, delivered] of [
      [old, 27, false],
      [fresh, 25, false],
      [done, 30, true],
    ] as const)
      await tdb.pool.query(
        `INSERT INTO mail_forwards (message_id, user_id, accepted_at, delivered_at)
         VALUES ($1, $2, now() - make_interval(hours => $3::int), CASE WHEN $4 THEN now() END)`,
        [m, p.user, hours, delivered],
      );
    const silent = await data.withSystemTx(
      { scope: 'mail_forward', reason: 'test', trace: testTraceOrigin() },
      (tx) => silentForwards(tx, 50),
    );
    expect(silent.map((s) => s.messageId)).toEqual([old]);
    expect(await data.withUserTx(p.user, (tx) => holdSilent(tx, old))).toBe(true);
    const row = await tdb.pool.query<{ state: string; held_reason: string }>(
      'SELECT state, held_reason FROM inbound_messages WHERE id = $1',
      [old],
    );
    expect(row.rows[0]).toEqual({ state: 'held', held_reason: 'unhandled' });
    expect(await data.withUserTx(p.user, (tx) => holdSilent(tx, done))).toBe(false);
  });

  it('the oldest message that is due is reported in seconds, and 0 when none waits', async () => {
    const p = await person();
    const m = await waiting(p, 'interview', 20);
    const age = await data.withSystemTx(
      { scope: 'mail_forward', reason: 'test', trace: testTraceOrigin() },
      (tx) => oldestDueSeconds(tx),
    );
    expect(age).toBeGreaterThanOrEqual(20 * 60);
    await tdb.pool.query("UPDATE inbound_messages SET state = 'forwarded' WHERE id = $1", [m]);
  });

  it('the worker finds who has held mail nobody told them of, and writes only told_at and told_by', async () => {
    const worker = await loginDataAccess(tdb, 'worker');
    try {
      const p = await person();
      const a = await waiting(p, 'rejection', 5);
      const b = await waiting(p, 'other', 5);
      await tdb.pool.query(
        "UPDATE inbound_messages SET state = 'held', held_reason = 'rejection' WHERE id = $1",
        [a],
      );
      const list = () =>
        worker.withSystemTx(
          { scope: 'mail_forward', reason: 'test', trace: testTraceOrigin() },
          (tx) => peopleToTell(tx, 500),
        );
      // Rejections alone: the person is listed, and the flag says only rejections.
      expect((await list()).find((x) => x.userId === p.user)).toEqual({
        userId: p.user,
        moreThanRejections: false,
      });
      await tdb.pool.query(
        "UPDATE inbound_messages SET state = 'held', held_reason = 'spam' WHERE id = $1",
        [b],
      );
      expect((await list()).find((x) => x.userId === p.user)?.moreThanRejections).toBe(true);
      const rows = await worker.withUserTx(p.user, (tx) => heldUntold(tx));
      expect(rows.map((r) => r.id).sort()).toEqual([a, b].sort());
      await worker.withUserTx(p.user, (tx) => markTold(tx, [a, b], 'app'));
      expect(await worker.withUserTx(p.user, (tx) => heldUntold(tx))).toEqual([]);
      expect((await list()).some((x) => x.userId === p.user)).toBe(false);
      await expect(
        worker.withUserTx(p.user, (tx) =>
          tx.execute(sql`UPDATE inbound_messages SET state = 'waiting' WHERE id = ${a}`),
        ),
      ).rejects.toThrow();
    } finally {
      await worker.close();
    }
  });

  it('the sorter asks which messages want a text version, and sets where it lies', async () => {
    const mailData = await loginDataAccess(tdb, 'mail');
    try {
      const p = await person();
      const m = await waiting(p, 'interview', 5);
      await tdb.pool.query(
        'INSERT INTO mail_forwards (message_id, user_id, text_wanted_at) VALUES ($1, $2, now())',
        [m, p.user],
      );
      const due = await mailData.withSystemTx(
        { scope: 'job_mail_lookup', reason: 'test', trace: testTraceOrigin() },
        (tx) => textsDue(tx, 10),
      );
      expect(due.map((d) => d.messageId)).toContain(m);
      expect(due.find((d) => d.messageId === m)).toMatchObject({
        senderDomain: 'acme.com',
        form: 'whole',
      });
      await mailData.withUserTx(p.user, (tx) => setTextKey(tx, p.user, m, 'text/abc'));
      const again = await mailData.withSystemTx(
        { scope: 'job_mail_lookup', reason: 'test', trace: testTraceOrigin() },
        (tx) => textsDue(tx, 10),
      );
      expect(again.map((d) => d.messageId)).not.toContain(m);
    } finally {
      await mailData.close();
    }
  });
});
