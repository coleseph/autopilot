/**
 * T-1014 AC 10 (T-1013 section 7): a rule that forwards everything pauses its own address, and a stranger
 * who knows the address cannot. Asked as the gate asks, under its own login role.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('the pause of a forwarding address (T-1014)', () => {
  let tdb: TestDatabase;
  beforeAll(async () => {
    tdb = await createTestDatabase();
  });
  afterAll(async () => {
    await tdb.drop();
  });

  async function address(way: 'application' | 'forwarding' = 'forwarding') {
    const [user, id, hash] = [randomUUID(), randomUUID(), randomBytes(32).toString('hex')];
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${user}`,
      `${user}@example.test`,
    ]);
    await tdb.pool.query("INSERT INTO mail_address_hashes VALUES (decode($1, 'hex'))", [hash]);
    await tdb.pool.query(
      `INSERT INTO mail_addresses (id, user_id, way, domain, enc_address, address_hash, mailbox_hash)
       VALUES ($1, $2, $3, 'replies.example', '\\x01', decode($4, 'hex'), $5)`,
      [id, user, way, hash, way === 'forwarding' ? randomBytes(32) : null],
    );
    return { user, id, hash };
  }
  async function drop(hash: string, own: boolean, times: number) {
    const c = await tdb.pool.connect();
    try {
      await c.query('SET ROLE autopilot_mail_gate');
      for (let i = 0; i < times; i++)
        await c.query('SELECT app_mail_gate_drop($1, $2)', [hash, own]);
    } finally {
      await c.query('RESET ROLE');
      c.release();
    }
  }
  /** `n` copies that were rightly addressed, `days` ago. */
  const sorted = (a: { user: string; id: string }, n: number, days = 0) =>
    tdb.pool.query(
      `WITH e AS (INSERT INTO email_events (user_id, source, message_key, category, action_taken, dry_run, received_at)
                  SELECT $1, 'forwarded', sha256((random()::text || g)::bytea), 'other', 'none', false, now()
                    FROM generate_series(1, $3::int) g RETURNING id)
       INSERT INTO inbound_messages (user_id, email_event_id, mail_address_id, state, created_at)
       SELECT $1, e.id, $2, 'sorted', now() - make_interval(days => $4) FROM e`,
      [a.user, a.id, n, days],
    );
  const state = async (id: string) =>
    (
      await tdb.pool.query<{ state: string }>('SELECT state FROM mail_addresses WHERE id = $1', [
        id,
      ])
    ).rows[0]?.state;

  it('T-1014 AC 10: a stranger’s 1,000 messages stop nothing', async () => {
    const a = await address();
    await drop(a.hash, false, 1_000);
    expect(await state(a.id)).toBe('active');
  }, 30_000);

<<<<<<< HEAD
  // An employer's reply by Bcc is such a message too: the +jobs address stands in no header. Ten a day
  // are far more than a person gets, and an address with more replies than that needs more to stop.
  it('T-1014 AC 10: the eleventh message of the person’s own rule that is not a reply pauses it', async () => {
=======
  it('T-1014 AC 10: the eleventh message of the person’s own rule that is not a reply pauses it', async () => {
>>>>>>> t-1014-part4
    const a = await address();
    await drop(a.hash, true, 10);
    expect(await state(a.id)).toBe('active');
    await drop(a.hash, true, 1);
    expect(await state(a.id)).toBe('paused');
  });

  it('T-1014 AC 10: a stranger’s junk does not help to pause it', async () => {
    const a = await address();
    await drop(a.hash, true, 10);
    await drop(a.hash, false, 50);
    expect(await state(a.id)).toBe('active');
  });

  it('T-1014: it goes on while most of what comes is rightly addressed today', async () => {
    const a = await address();
    await sorted(a, 12);
    await drop(a.hash, true, 12);
    expect(await state(a.id)).toBe('active');
    await drop(a.hash, true, 1);
    expect(await state(a.id)).toBe('paused');
    const b = await address();
    await sorted(b, 50, 2);
    await drop(b.hash, true, 11);
    expect(await state(b.id)).toBe('paused');
  });

  it('T-1014 AC 10: an application address never pauses', async () => {
    const a = await address('application');
    await drop(a.hash, true, 50);
    expect(await state(a.id)).toBe('active');
  });
});
