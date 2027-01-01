/**
 * T-1015: the person's list of employers' replies. Read as the app login, under RLS: only their own
 * rows, newest first, and nothing of a message but what it was and where it stands.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from './__tests__/db.js';
import { findMailCopy, listJobMail, setMailCopy } from './job-mail.js';

describe.skipIf(DATABASE_URL === undefined)('the list of employers’ replies (T-1015)', () => {
  let tdb: TestDatabase;
  let data: Awaited<ReturnType<typeof loginDataAccess>>;
  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app');
  });
  afterAll(async () => {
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
  /** One message, `hoursAgo` old; `held` makes it a held one with that reason. */
  async function message(
    p: { user: string; id: string },
    o: { category: string; domain: string | null; hoursAgo: number; held?: string },
  ) {
    const e = await tdb.pool.query<{ id: string }>(
      `INSERT INTO email_events (user_id, source, message_key, sender_domain, category, action_taken, dry_run, received_at)
       VALUES ($1, 'address', decode($2, 'hex'), $3, $4, 'none', false, now() - make_interval(hours => $5)) RETURNING id`,
      [p.user, randomBytes(32).toString('hex'), o.domain, o.category, o.hoursAgo],
    );
    await tdb.pool.query(
      `INSERT INTO inbound_messages (user_id, email_event_id, mail_address_id, state, held_reason, object_key)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        p.user,
        e.rows[0]?.id,
        p.id,
        o.held === undefined ? 'waiting' : 'held',
        o.held ?? null,
        randomUUID(),
      ],
    );
  }

  it('T-1015 lists the newest first, with what each was and where it stands', async () => {
    const a = await person();
    await message(a, { category: 'rejection', domain: 'old.example', hoursAgo: 30 });
    await message(a, { category: 'interview_scheduling', domain: 'new.example', hoursAgo: 1 });
    await message(a, { category: 'other', domain: 'spam.example', hoursAgo: 5, held: 'spam' });
    const rows = await data.withUserTx(a.user, (tx) => listJobMail(tx, a.user, 10, 0));
    expect(rows.map((r) => r.senderDomain)).toEqual(['new.example', 'spam.example', 'old.example']);
    expect(rows[1]).toMatchObject({ state: 'held', heldReason: 'spam', way: 'application' });
    expect(rows[0]?.receivedAt).toBeInstanceOf(Date);
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual(
      [
        'applicationId',
        'category',
        'heldReason',
        'id',
        'readable',
        'receivedAt',
        'senderDomain',
        'state',
        'toldAt',
        'way',
      ].sort(),
    );
  });

  it('T-1015 pages with a limit and an offset', async () => {
    const a = await person();
    for (let i = 0; i < 5; i++)
      await message(a, { category: 'other', domain: `d${i}.example`, hoursAgo: i });
    const page = await data.withUserTx(a.user, (tx) => listJobMail(tx, a.user, 2, 2));
    expect(page.map((r) => r.senderDomain)).toEqual(['d2.example', 'd3.example']);
  });

  it('T-1015 never shows another person’s mail, not even when asked for their id', async () => {
    const a = await person();
    const b = await person();
    await message(b, { category: 'interview_scheduling', domain: 'b.example', hoursAgo: 1 });
    expect(await data.withUserTx(a.user, (tx) => listJobMail(tx, a.user, 10, 0))).toEqual([]);
    expect(await data.withUserTx(a.user, (tx) => listJobMail(tx, b.user, 10, 0))).toEqual([]);
  });

  it('T-1015 lists a message that was never sorted, with no category', async () => {
    const a = await person();
    await tdb.pool.query(
      `INSERT INTO inbound_messages (user_id, mail_address_id, state, held_reason, object_key)
       VALUES ($1, $2, 'held', 'unhandled', $3)`,
      [a.user, a.id, randomUUID()],
    );
    const rows = await data.withUserTx(a.user, (tx) => listJobMail(tx, a.user, 10, 0));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ category: null, senderDomain: null, heldReason: 'unhandled' });
  });

  describe('the readable copy (T-1015)', () => {
    const idOf = async (userId: string) =>
      (
        await tdb.pool.query<{ id: string }>(
          'SELECT id FROM inbound_messages WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1',
          [userId],
        )
      ).rows[0]?.id ?? '';
    const sorter = () => loginDataAccess(tdb, 'mail');

    it('is found for its owner for 7 days from arrival, and then it is not', async () => {
      const a = await person();
      await message(a, { category: 'other', domain: 'fresh.example', hoursAgo: 2 });
      const id = await idOf(a.user);
      const mail = await sorter();
      try {
        expect(
          await mail.withUserTx(a.user, (tx) =>
            setMailCopy(tx, a.user, id, { object: 'o-1', wrapped: new Uint8Array([7]) }),
          ),
        ).toBe(true);
        // A second copy is not written over the first.
        expect(
          await mail.withUserTx(a.user, (tx) =>
            setMailCopy(tx, a.user, id, { object: 'o-2', wrapped: new Uint8Array([8]) }),
          ),
        ).toBe(false);
      } finally {
        await mail.close();
      }
      const found = await data.withUserTx(a.user, (tx) => findMailCopy(tx, a.user, id));
      expect(found).toMatchObject({ object: 'o-1' });
      expect([...(found?.wrapped ?? [])]).toEqual([7]);
      expect((found?.readableUntil.getTime() ?? 0) - (found?.receivedAt.getTime() ?? 0)).toBe(
        7 * 24 * 3600 * 1000,
      );
      const listed = await data.withUserTx(a.user, (tx) => listJobMail(tx, a.user, 10, 0));
      expect(listed[0]?.readable).toBe(true);
      // Day 7 plus one minute, with the object still there: the row is no longer readable.
      await tdb.pool.query(
        "UPDATE email_events SET received_at = now() - interval '7 days 1 minute' WHERE user_id = $1",
        [a.user],
      );
      expect(await data.withUserTx(a.user, (tx) => findMailCopy(tx, a.user, id))).toBeNull();
      expect(
        (await data.withUserTx(a.user, (tx) => listJobMail(tx, a.user, 10, 0)))[0]?.readable,
      ).toBe(false);
    });

    it('is found for nobody else, even with the right id', async () => {
      const a = await person();
      const b = await person();
      await message(a, { category: 'other', domain: 'x.example', hoursAgo: 1 });
      const id = await idOf(a.user);
      await tdb.pool.query(
        "UPDATE inbound_messages SET copy_object = 'o', wrapped_key = '\\x01', copy_at = now() WHERE id = $1",
        [id],
      );
      expect(await data.withUserTx(b.user, (tx) => findMailCopy(tx, b.user, id))).toBeNull();
      expect(await data.withUserTx(b.user, (tx) => findMailCopy(tx, a.user, id))).toBeNull();
      expect(await data.withUserTx(a.user, (tx) => findMailCopy(tx, a.user, id))).not.toBeNull();
    });
  });
});
