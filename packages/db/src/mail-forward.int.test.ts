/** T-1016 section 3 and 4: what the forwarder may claim, and in what order. */
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('app_mail_forward_claim', () => {
  let tdb: TestDatabase;
  beforeAll(async () => {
    tdb = await createTestDatabase();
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
});
