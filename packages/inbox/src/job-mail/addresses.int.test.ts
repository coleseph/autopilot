/**
 * T-1014 part 2, real Postgres: making, replacing and closing an address, and what the gate's own
 * login then sees of it. The gate runs on the connection of `autopilot_mail_gate_login`.
 */
import { randomUUID } from 'node:crypto';
import { UserKey } from '@autopilot/crypto';
import {
  addMailRuleTargets,
  decryptField,
  listMailAddresses,
  mailAddressRef,
  type DataAccessHandle,
} from '@autopilot/db';
import { mailGateStore } from '@autopilot/db/mail-gate';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeMailAddress, type NewMailAddress } from './addresses.js';
import { jobMailHash, judge } from './index.js';

const KEY = Buffer.alloc(32, 9);
const DOMAIN = 'replies.example.test';

describe.skipIf(DATABASE_URL === undefined)('addresses for replies (T-1014)', () => {
  let tdb: TestDatabase;
  let app: DataAccessHandle;
  const emailOf = (id: string) => `u-${id.slice(0, 8)}@example.test`;
  const keyOf = (id: string) => new UserKey(id, 1, Buffer.alloc(32, 7));

  const newUser = async (): Promise<string> => {
    const id = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      id,
      `wos-${id}`,
      emailOf(id),
    ]);
    return id;
  };
  const make = (userId: string, way: NewMailAddress['way'], random?: (n: number) => Uint8Array) =>
    app.withUserTx(userId, (tx) =>
      makeMailAddress(
        tx,
        { user: keyOf(userId), address: KEY, ...(random === undefined ? {} : { random }) },
        {
          userId,
          way,
          domain: DOMAIN,
          name: 'Jane Doe',
          accountEmail: emailOf(userId),
          jobsAddresses: [emailOf(userId).replace('@', '+jobs@')],
        },
      ),
    );
  const made = async (...args: Parameters<typeof make>): Promise<string> => {
    const res = await make(...args);
    if (!res.made) throw new Error('not made');
    return res.address;
  };
  const list = (userId: string) => app.withUserTx(userId, (tx) => listMailAddresses(tx, userId));
  const aWeekPasses = (userId: string) =>
    tdb.pool.query(
      `UPDATE mail_addresses SET created_at = created_at - interval '8 days' WHERE user_id = $1`,
      [userId],
    );
  /** The gate's own login: SET SESSION AUTHORIZATION checks everything as on RDS. */
  async function asGate<T>(fn: (store: ReturnType<typeof mailGateStore>) => Promise<T>) {
    const c = await tdb.pool.connect();
    try {
      await c.query('SET SESSION AUTHORIZATION autopilot_mail_gate_login');
      return await fn(mailGateStore(c));
    } finally {
      await c.query('RESET SESSION AUTHORIZATION').catch(() => undefined);
      c.release();
    }
  }
  const find = (address: string) => asGate((s) => s.find(jobMailHash(KEY, 'address', address)));

  beforeAll(async () => {
    tdb = await createTestDatabase();
    app = await loginDataAccess(tdb, 'app');
  });
  afterAll(async () => {
    await app.close();
    await tdb.drop();
  });

  it('T-1014: an address is sealed for its person and known to the gate by its hash only', async () => {
    const jane = await newUser();
    const address = await made(jane, 'application');
    expect(address).toMatch(/^jane\.doe\.[a-z2-9]{8}@replies\.example\.test$/u);
    const [row] = await list(jane);
    if (row === undefined) throw new Error('no row');
    expect(decryptField(keyOf(jane), mailAddressRef(jane, row.id), row.encAddress)).toBe(address);
    const stored = await tdb.pool.query<{ t: string }>(
      'SELECT row_to_json(a)::text AS t FROM mail_addresses a WHERE id = $1',
      [row.id],
    );
    expect(stored.rows[0]?.t).not.toContain('jane');
    expect(await find(address)).toEqual({
      way: 'application',
      state: 'active',
      jobsHashes: [],
      mailboxHash: null,
      setupOpen: false,
    });
    expect(await find(`jane.doe.zzzzzzzz@${DOMAIN}`)).toBeNull();
  });

  it('T-1014: a forwarded copy passes for each tag that was ever on a form, and for no other mail', async () => {
    const id = await newUser();
    const address = await made(id, 'forwarding');
    expect(address).toMatch(/^f-[a-z2-9]{26}@in\.replies\.example\.test$/u);
    const tagged = (tag: string) => emailOf(id).replace('@', `${tag}@`);
    await app.withUserTx(id, (tx) =>
      addMailRuleTargets(tx, id, [jobMailHash(KEY, 'mailbox', tagged('+backend'))]),
    );
    const record = await find(address);
    const verdict = (to: string) =>
      judge(
        {
          envelopeFrom: emailOf(id).replace('@', '+caf_=x@'),
          headers: [{ name: 'To', value: to }],
          headersTruncated: false,
          spfPass: true,
        },
        'forwarding',
        record,
        KEY,
      );
    expect(verdict(tagged('+jobs')).pass).toBe(true);
    expect(verdict(tagged('+backend')).pass).toBe(true);
    expect(verdict(emailOf(id))).toMatchObject({ pass: false, drop: { ownMailbox: true } });
  });

  it('T-1014: one application address a week; the old one stays open, and a sixth closes the oldest', async () => {
    const id = await newUser();
    const first = await made(id, 'application');
    const again = await make(id, 'application');
    if (again.made) throw new Error('made twice in a week');
    expect(again.nextAt.getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000);
    const all = [first];
    for (let i = 0; i < 5; i += 1) {
      await aWeekPasses(id);
      all.push(await made(id, 'application'));
    }
    const states = await Promise.all(all.map(async (a) => (await find(a))?.state));
    expect(states).toEqual(['closed', 'active', 'active', 'active', 'active', 'active']);
    expect((await list(id)).filter((r) => !r.replaced)).toHaveLength(1);
  });

  it('T-1014: a new forwarding address closes the old one at once, and ten a day are enough', async () => {
    const id = await newUser();
    const first = await made(id, 'forwarding');
    const second = await made(id, 'forwarding');
    expect((await find(first))?.state).toBe('closed');
    expect((await find(second))?.state).toBe('active');
    for (let i = 0; i < 8; i += 1) await made(id, 'forwarding');
    expect((await make(id, 'forwarding')).made).toBe(false);
  });

  it('T-1014: two requests at once make one address', async () => {
    const id = await newUser();
    const res = await Promise.all([make(id, 'application'), make(id, 'application')]);
    expect(res.filter((r) => r.made)).toHaveLength(1);
  });

  it('T-1014: an address is never given twice, also after the account that had it is gone', async () => {
    const fixed = (n: number) => new Uint8Array(n).fill(3);
    const gone = await newUser();
    const address = await made(gone, 'application', fixed);
    await tdb.pool.query('DELETE FROM users WHERE id = $1', [gone]);
    const left = await tdb.pool.query('SELECT 1 FROM mail_addresses WHERE user_id = $1', [gone]);
    expect(left.rows).toEqual([]);
    // Only the hash is left: the gate still says it was given and is closed (T-1016 section 8).
    expect(await find(address)).toEqual({
      way: null,
      state: 'closed',
      jobsHashes: [],
      mailboxHash: null,
      setupOpen: false,
    });

    const next = await newUser();
    let call = 0;
    const secondTry = (n: number) => new Uint8Array(n).fill(call++ === 0 ? 3 : 4);
    expect(await made(next, 'application', secondTry)).not.toBe(address);
    await expect(make(await newUser(), 'application', fixed)).rejects.toThrow('five tries');
  });

  it('T-1014: drops are counted by day, apart for the own mailbox, and never for an application address', async () => {
    const id = await newUser();
    const forwarding = await made(id, 'forwarding');
    const application = await made(id, 'application');
    const drop = (address: string, own: boolean) =>
      asGate((s) => s.countDrop(jobMailHash(KEY, 'address', address), own));
    const counts = async () =>
      (
        await tdb.pool.query<{ way: string; own: number; other: number }>(
          `SELECT way, drops_own AS own, drops_other AS other FROM mail_addresses
            WHERE user_id = $1 ORDER BY way`,
          [id],
        )
      ).rows;
    await drop(forwarding, true);
    await drop(forwarding, false);
    await drop(forwarding, false);
    await drop(application, true);
    expect(await counts()).toEqual([
      { way: 'application', own: 0, other: 0 },
      { way: 'forwarding', own: 1, other: 2 },
    ]);
    await tdb.pool.query('UPDATE mail_addresses SET drop_day = drop_day - 1 WHERE user_id = $1', [
      id,
    ]);
    await drop(forwarding, true);
    expect((await counts())[1]).toEqual({ way: 'forwarding', own: 1, other: 0 });
  });

  it('T-1014: nobody sees or changes the addresses of another person', async () => {
    const [a, b] = [await newUser(), await newUser()];
    await made(a, 'application');
    expect(await app.withUserTx(b, (tx) => listMailAddresses(tx, a))).toEqual([]);
    await expect(
      app.withUserTx(b, (tx) => addMailRuleTargets(tx, a, ['00'.repeat(32)])),
    ).rejects.toThrow();
  });
});
