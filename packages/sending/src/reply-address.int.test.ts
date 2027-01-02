/**
 * T-1014 part 2b, real Postgres: the person's address for employers' replies reaches the fill plan,
 * opened with their key, and only as long as it takes mail. It is S2, so no S3 read is audited.
 */
import { randomUUID } from 'node:crypto';
import type { FormSchema } from '@autopilot/ats-core';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { UserKey } from '@autopilot/crypto';
import {
  claimMailAddress,
  encryptField,
  mailAddressRef,
  saveApplicationAnswer,
  type DataAccessHandle,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { planInTx, planWithContext } from './plan.js';

const ADDRESS = 'jane.k7m2q9xa@replies.example.test';
const SCHEMA: FormSchema = {
  version: 1,
  ats: 'greenhouse',
  source: 'api',
  fields: [
    {
      key: 'email',
      signature: 'gh:email',
      label: 'Email',
      family: 'text',
      answerType: 'email',
      options: [],
      required: true,
      section: 'standard',
      sensitivity: 'S1',
      knownIntent: 'email',
    },
  ],
};

describe.skipIf(DATABASE_URL === undefined)('T-1014: the reply address in a fill plan', () => {
  let tdb: TestDatabase;
  let data: DataAccessHandle;
  const user = randomUUID();
  const address = randomUUID();
  const application = randomUUID();
  const key = new UserKey(user, 1, Buffer.alloc(32, 7));
  const plan = () => data.withUserTx(user, (tx) => planInTx(tx, user, application, SCHEMA, key));

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app');
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      'wos-1',
      'jane@example.test',
    ]);
    await tdb.pool.query(
      "INSERT INTO applications (id, user_id, state, lane, ats) VALUES ($1, $2, 'queued', 'one_tap', 'greenhouse')",
      [application, user],
    );
    await data.withUserTx(user, async (tx) => {
      const hash = 'ab'.repeat(32);
      const claimed = await claimMailAddress(tx, {
        id: address,
        userId: user,
        way: 'application',
        domain: 'replies.example.test',
        encAddress: encryptField(key, mailAddressRef(user, address), ADDRESS),
        addressHash: hash,
        mailboxHash: null,
      });
      expect(claimed).toBe(true);
      await saveApplicationAnswer(tx, {
        trace: testTraceOrigin(),
        userId: user,
        applicationId: application,
        fieldSignature: 'gh:email',
        intentKey: 'email',
        decision: 'stored',
        status: 'ready',
        answerRef: `mail_address:${address}`,
        value: null,
        factIds: [],
        validatorReport: { source: 'account' },
        promptVersion: null,
      });
    });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('T-1014 AC 5: fills the address, without an S3 audit row', async () => {
    expect((await plan()).ops).toMatchObject([
      { signature: 'gh:email', kind: 'type', value: ADDRESS },
    ]);
    const { fallbacks } = await data.withUserTx(user, (tx) =>
      planWithContext(tx, user, application, SCHEMA, key),
    );
    expect(fallbacks).toEqual([{ signature: 'gh:email', value: 'jane@example.test' }]);
    const audit = await tdb.pool.query('SELECT action FROM audit_events');
    expect(audit.rows).toEqual([]);
  });

  it('an address that was closed since fills nothing, and the field asks for the person', async () => {
    await tdb.pool.query(
      `UPDATE mail_addresses SET state = 'closed', closed_at = now() WHERE id = $1`,
      [address],
    );
    const closed = await plan();
    expect(closed.ops).toEqual([]);
    expect(closed.needsYou).toMatchObject([{ signature: 'gh:email', reason: 'ref_missing' }]);
  });
});
