/**
 * T-1017, real Postgres: choosing the address for employers' replies makes what is needed once, keeps
 * the rule's targets in step with the profiles, and never changes an application that is prepared.
 */
import { randomUUID } from 'node:crypto';
import { UserKey } from '@autopilot/crypto';
import { readReplyAddressChoice, type DataAccessHandle } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chooseReplyAddress, type ReplyAddressChoice } from './reply-address.js';

const KEY = Buffer.alloc(32, 9);
const DOMAIN = 'replies.example.test';

describe.skipIf(DATABASE_URL === undefined)('choosing the reply address (T-1017)', () => {
  let tdb: TestDatabase;
  let app: DataAccessHandle;
  const newUser = async (): Promise<string> => {
    const id = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      id,
      `wos-${id}`,
      `u-${id.slice(0, 8)}@example.test`,
    ]);
    return id;
  };
  const choose = (userId: string, choice: ReplyAddressChoice) =>
    app.withUserTx(userId, (tx) =>
      chooseReplyAddress(
        tx,
        { user: new UserKey(userId, 1, Buffer.alloc(32, 7)), address: KEY },
        { userId, choice, domain: DOMAIN },
      ),
    );
  const targets = async (userId: string) =>
    (
      await tdb.pool.query<{ n: string }>(
        'SELECT count(*) AS n FROM mail_rule_targets WHERE user_id = $1',
        [userId],
      )
    ).rows[0]?.n;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    app = await loginDataAccess(tdb, 'app');
  });
  afterAll(async () => {
    await app.close();
    await tdb.drop();
  });

  it('an address of ours is made once, and choosing it again returns the same one', async () => {
    const id = await newUser();
    await tdb.pool.query("UPDATE users SET legal_name = 'Jane Doe' WHERE id = $1", [id]);
    const a = await choose(id, 'application');
    if (a.kind !== 'chosen') throw new Error('not chosen');
    expect(a.state.applicationAddress).toMatch(new RegExp(`@${DOMAIN}$`));
    expect(a.state.applicationAddress).toMatch(/^jane\.doe\./u);
    const b = await choose(id, 'application');
    expect(b).toMatchObject({
      kind: 'chosen',
      state: { applicationAddress: a.state.applicationAddress },
    });
    expect(await app.withUserTx(id, (tx) => readReplyAddressChoice(tx, id))).toBe('application');
  });

  it('the own rule gets a forwarding address and the +jobs target; the plain choice keeps both', async () => {
    const id = await newUser();
    const f = await choose(id, 'forwarding');
    if (f.kind !== 'chosen') throw new Error('not chosen');
    expect(f.state.forwardingAddress).toMatch(new RegExp(`@in\\.${DOMAIN}$`));
    expect(await targets(id)).toBe('1');
    const plain = await choose(id, null);
    expect(plain).toMatchObject({
      kind: 'chosen',
      state: { choice: null, forwardingAddress: f.state.forwardingAddress },
    });
    expect(await app.withUserTx(id, (tx) => readReplyAddressChoice(tx, id))).toBeNull();
  });

  it('a new profile tag joins the rule targets when forwarding is chosen again', async () => {
    const id = await newUser();
    await choose(id, 'forwarding');
    await tdb.pool.query(
      `INSERT INTO profiles (user_id, name, contact_email_override) VALUES ($1, 'Backend', $2)`,
      [id, `u-${id.slice(0, 8)}+backend@example.test`],
    );
    await choose(id, 'forwarding');
    expect(await targets(id)).toBe('2');
  });

  it('another person’s rows are never touched', async () => {
    const a = await newUser();
    const b = await newUser();
    await choose(a, 'application');
    expect(await app.withUserTx(b, (tx) => readReplyAddressChoice(tx, b))).toBeNull();
  });
});
