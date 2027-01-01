/** T-1016 section 4: SES's words applied against real Postgres, as the forwarder's login. */
import { randomBytes, randomUUID } from 'node:crypto';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import type { DataAccessHandle } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleSesEvent } from './handler.js';

const NOW = new Date('2027-01-01T10:00:00Z');

describe.skipIf(DATABASE_URL === undefined)('handleSesEvent', () => {
  let tdb: TestDatabase;
  let data: DataAccessHandle;
  const deleted: string[] = [];
  const deps = () => ({
    data,
    deleteObject: (k: string) => {
      deleted.push(k);
      return Promise.resolve();
    },
    now: () => NOW,
    trace: testTraceOrigin,
  });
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
  /** A message that was handed to SES as try 1. */
  async function sent(p: { user: string; id: string }, key = randomUUID()) {
    const e = await tdb.pool.query<{ id: string }>(
      `INSERT INTO email_events (user_id, source, message_key, sender_domain, category, action_taken, dry_run, received_at)
       VALUES ($1, 'address', decode($2, 'hex'), 'acme.com', 'interview', 'none', false, now()) RETURNING id`,
      [p.user, randomBytes(32).toString('hex')],
    );
    const m = await tdb.pool.query<{ id: string }>(
      `INSERT INTO inbound_messages (user_id, email_event_id, mail_address_id, state, object_key)
       VALUES ($1, $2, $3, 'waiting', $4) RETURNING id`,
      [p.user, e.rows[0]?.id, p.id, key],
    );
    const id = m.rows[0]?.id ?? '';
    await tdb.pool.query(
      `INSERT INTO mail_forwards (message_id, user_id, tries, lease_until, accepted_at)
       VALUES ($1, $2, 1, now() - interval '1 minute', now())`,
      [id, p.user],
    );
    await tdb.pool.query(
      `INSERT INTO mail_destinations (user_id, mailbox_hash) VALUES ($1, decode($2, 'hex'))
       ON CONFLICT DO NOTHING`,
      [p.user, randomBytes(32).toString('hex')],
    );
    return id;
  }
  const word = (id: string, eventType: string, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ eventType, mail: { tags: { forward: [id], try: ['1'] } }, ...extra });
  const state = async (id: string) =>
    (
      await tdb.pool.query<{
        state: string;
        held_reason: string | null;
        object_key: string | null;
      }>('SELECT state, held_reason, object_key FROM inbound_messages WHERE id = $1', [id])
    ).rows[0];

  it('a delivery forwards the message, deletes the object, then clears the key', async () => {
    const p = await person();
    const key = randomUUID();
    const id = await sent(p, key);
    expect(await handleSesEvent(deps(), word(id, 'Delivery'))).toBe('applied');
    expect(deleted).toContain(key);
    expect(await state(id)).toEqual({ state: 'forwarded', held_reason: null, object_key: null });
    // Twice changes nothing.
    expect(await handleSesEvent(deps(), word(id, 'Delivery'))).toBe('applied');
  });

  it('a delivery also deletes the text version, when there is one', async () => {
    const p = await person();
    const id = await sent(p);
    await tdb.pool.query("UPDATE mail_forwards SET text_key = 'text/xyz' WHERE message_id = $1", [
      id,
    ]);
    await handleSesEvent(deps(), word(id, 'Delivery'));
    expect(deleted).toContain('text/xyz');
    const { rows } = await tdb.pool.query(
      'SELECT text_key FROM mail_forwards WHERE message_id = $1',
      [id],
    );
    expect(rows[0]).toEqual({ text_key: null });
  });

  it('an object that another row is still owed stays', async () => {
    const p = await person();
    const key = randomUUID();
    const a = await sent(p, key);
    await sent(await person(), key);
    await handleSesEvent(deps(), word(a, 'Delivery'));
    expect(deleted).not.toContain(key);
    expect((await state(a))?.object_key).toBe(key);
  });

  it('two permanent bounces pause the mailbox and hold what waits; a complaint pauses at once', async () => {
    const p = await person();
    const a = await sent(p);
    const b = await sent(p);
    const bounce = { bounce: { bounceType: 'Permanent', bounceSubType: 'General' } };
    await handleSesEvent(deps(), word(a, 'Bounce', bounce));
    expect((await state(a))?.state).toBe('waiting');
    await handleSesEvent(deps(), word(b, 'Bounce', bounce));
    expect((await state(a))?.held_reason).toBe('refused');
    const q = await person();
    const c = await sent(q);
    await handleSesEvent(deps(), word(c, 'Complaint'));
    const { rows } = await tdb.pool.query(
      'SELECT pause_reason FROM mail_destinations WHERE user_id = $1',
      [q.user],
    );
    expect(rows[0]).toEqual({ pause_reason: 'complaint' });
  });

  it('a virus found on the way out holds the message', async () => {
    const p = await person();
    const id = await sent(p);
    await handleSesEvent(deps(), word(id, 'Reject'));
    expect(await state(id)).toMatchObject({ state: 'held', held_reason: 'virus' });
  });

  it('an event for a row that is gone, or one it cannot read, does nothing', async () => {
    expect(await handleSesEvent(deps(), word(randomUUID(), 'Delivery'))).toBe('gone');
    expect(await handleSesEvent(deps(), 'nonsense')).toBe('unreadable');
  });
});
