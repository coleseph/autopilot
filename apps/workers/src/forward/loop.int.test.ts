/** T-1016 section 4 and 10: the whole round against real Postgres, with SES and S3 made up. */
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
import { forwardRound, type LoopDeps } from './loop.js';
import { createForwardPorts } from './ports.js';

const RAW = Buffer.from(
  'From: Ann <ann@acme.com>\r\nSubject: Interview\r\nContent-Type: text/plain\r\n\r\nHello\r\n',
);

describe.skipIf(DATABASE_URL === undefined)('forwardRound', () => {
  let tdb: TestDatabase;
  let data: DataAccessHandle;
  const sent: { to: string; tags: { forward: string; try: number }; bytes: Uint8Array }[] = [];
  let kill = false;
  const deps = (): LoopDeps => ({
    data,
    ports: createForwardPorts({
      data: {
        withUserTx: (u, fn) => data.withUserTx(u, fn),
        withGlobalReadTx: (fn) =>
          kill ? Promise.reject(new Error('down')) : data.withGlobalReadTx(fn),
      },
      s3: {
        send: () => Promise.resolve({ Body: { transformToByteArray: () => Promise.resolve(RAW) } }),
      } as never,
      bucket: 'b',
      send: (bytes, to, tags) => {
        sent.push({ bytes, to, tags });
        return Promise.resolve();
      },
      mailboxKey: Buffer.alloc(32, 3),
      allowed: null,
    }),
    config: {
      from: 'replies@fwd.mail.test',
      productName: 'Autopilot',
      ourDomains: ['mail.test'],
      tripKey: Buffer.alloc(32, 1),
      now: () => new Date(),
    },
    trace: testTraceOrigin,
    log: { warn: () => undefined },
    sleep: () => Promise.resolve(),
  });
  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'forward');
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  async function person(verified = true) {
    const [user, id, hash] = [randomUUID(), randomUUID(), randomBytes(32).toString('hex')];
    await tdb.pool.query(
      `INSERT INTO users (id, workos_user_id, email, email_verified_at) VALUES ($1, $2, $3, ${verified ? 'now()' : 'NULL'})`,
      [user, `w_${user}`, `${user}@example.test`],
    );
    await tdb.pool.query("INSERT INTO mail_address_hashes VALUES (decode($1, 'hex'))", [hash]);
    await tdb.pool.query(
      `INSERT INTO mail_addresses (id, user_id, way, domain, enc_address, address_hash)
       VALUES ($1, $2, 'application', 'replies.example', '\\x01', decode($3, 'hex'))`,
      [id, user, hash],
    );
    const e = await tdb.pool.query<{ id: string }>(
      `INSERT INTO email_events (user_id, source, message_key, sender_domain, category, action_taken, dry_run, received_at)
       VALUES ($1, 'address', decode($2, 'hex'), 'acme.com', 'interview', 'none', false, now()) RETURNING id`,
      [user, randomBytes(32).toString('hex')],
    );
    const m = await tdb.pool.query<{ id: string }>(
      `INSERT INTO inbound_messages (user_id, email_event_id, mail_address_id, state, object_key, sender_verified)
       VALUES ($1, $2, $3, 'waiting', $4, true) RETURNING id`,
      [user, e.rows[0]?.id, id, randomUUID()],
    );
    return { user, msg: m.rows[0]?.id ?? '' };
  }

  it('sends a waiting message once, to the person, and records that SES took it', async () => {
    const p = await person();
    sent.length = 0;
    expect(await forwardRound(deps())).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe(`${p.user}@example.test`);
    expect(sent[0]?.tags).toEqual({ forward: p.msg, try: 1 });
    expect(Buffer.from(sent[0]?.bytes ?? []).toString('latin1')).toContain('via Autopilot');
    const { rows } = await tdb.pool.query(
      'SELECT accepted_at IS NOT NULL AS a FROM mail_forwards WHERE message_id = $1',
      [p.msg],
    );
    expect(rows[0]).toEqual({ a: true });
    // SES has it: nothing more goes.
    expect(await forwardRound(deps())).toBe(0);
    expect(sent).toHaveLength(1);
  });

  it('sends nothing to an unverified mailbox, or when the switch cannot be read', async () => {
    await person(false);
    sent.length = 0;
    await forwardRound(deps());
    expect(sent).toHaveLength(0);
    await person();
    kill = true;
    await forwardRound(deps());
    kill = false;
    expect(sent).toHaveLength(0);
  });
});
