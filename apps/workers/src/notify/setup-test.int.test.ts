/**
 * T-1017 AC 3, real Postgres 16: the test message of a set-up goes to the person's +jobs address through the
 * notification email port, only while its mark is the one of an open set-up that has not come back.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { testMarkHash, newTestMark } from '@autopilot/inbox';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { originIt } from '@autopilot/observability/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { sendSetupTest, type NotifyDeps } from './deliver.js';
import { MemoryEmailSender, MemoryPushSender } from './senders.js';

const it = originIt(vitestIt);
describe.skipIf(DATABASE_URL === undefined)('T-1017 the test message of a set-up', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let mail: MemoryEmailSender;
  let deps: NotifyDeps;
  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    mail = new MemoryEmailSender();
    deps = { data, email: mail, push: new MemoryPushSender() };
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  async function setup(over: { mark?: string; minutes?: number; seen?: boolean } = {}) {
    const user = randomUUID();
    const [id, hash] = [randomUUID(), randomBytes(32).toString('hex')];
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${user}`,
      `jane.doe.${user.slice(0, 8)}@example.test`,
    ]);
    await tdb.pool.query("INSERT INTO mail_address_hashes VALUES (decode($1, 'hex'))", [hash]);
    await tdb.pool.query(
      `INSERT INTO mail_addresses (id, user_id, way, domain, enc_address, address_hash, mailbox_hash)
       VALUES ($1, $2, 'forwarding', 'replies.example', '\\x01', decode($3, 'hex'), decode($3, 'hex'))`,
      [id, user, hash],
    );
    const mark = over.mark ?? newTestMark();
    await tdb.pool.query(
      `INSERT INTO mail_setups (user_id, mail_address_id, expires_at, test_hash, test_sent_at, test_seen_at)
       VALUES ($1, $2, now() + make_interval(mins => $3), $4, now(), $5)`,
      [user, id, over.minutes ?? 30, testMarkHash(mark), over.seen === true ? new Date() : null],
    );
    return { user, mark };
  }

  it('sends one message to the +jobs address, with the mark in the subject and nothing else of ours', async () => {
    const { user, mark } = await setup();
    expect(await sendSetupTest(deps, user, mark, `t:${randomUUID()}`)).toBe('sent');
    const sent = mail.sent.at(-1);
    expect(sent?.to).toMatch(/^jane\.doe\.[0-9a-f]{8}\+jobs@example\.test$/u);
    expect(sent?.subject).toBe(`Autopilot test message at-${mark}`);
  });

  it('sends nothing for another mark, an ended set-up or a test that came back', async () => {
    const before = mail.sent.length;
    const a = await setup();
    expect(await sendSetupTest(deps, a.user, newTestMark(), 'k1')).toBe('skipped');
    const b = await setup({ minutes: -5 });
    expect(await sendSetupTest(deps, b.user, b.mark, 'k2')).toBe('skipped');
    const c = await setup({ seen: true });
    expect(await sendSetupTest(deps, c.user, c.mark, 'k3')).toBe('skipped');
    expect(mail.sent.length).toBe(before);
  });
});
