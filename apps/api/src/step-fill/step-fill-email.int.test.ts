/**
 * T-754 with T-1014: the email a step fill hands out is the address chosen for the application
 * (`replyEmailRef`, decided by `applicationEmail`), never a second rule of its own. Real Postgres,
 * the made-up vendor host of `test/step-fill.ts`; no employer's form is used.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { UserKey } from '@autopilot/crypto';
import {
  claimMailAddress,
  encryptField,
  mailAddressRef,
  setReplyAddressChoice,
  type DataAccess,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  openFillSwitchForOwnerForTest,
  type TestDatabase,
} from '@autopilot/db/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDeps } from '../../test/helpers';
import {
  FAKE_STEP_SYSTEM as FAKE,
  FILL_TEST_ENTRY as ENTRY,
  FILL_TEST_SOURCE as SOURCE,
  newStepFillApp,
  seedStepFill,
} from '../../test/step-fill';
import { buildApp } from '../app';
import type { Database } from '../deps';
import { createStepFillService } from './service';

const A = randomUUID();
const B = randomUUID();
const URL = 'https://apply.workable.example/exampleco/j/JOB1/apply';
const OURS = 'ada.example.k7m2q9xa@replies.example.test';

describe.skipIf(DATABASE_URL === undefined)('T-754 step-fill email (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;
  let application = '';
  let session = '';
  let keyCalls = 0;
  const key = new UserKey(A, 1, randomBytes(32));

  const call = (path: string, body: object) =>
    app.inject({
      method: 'POST',
      url: `/v1/extension/step-fill/${path}`,
      headers: { 'x-test-user': A, 'x-test-audience': 'extension' },
      payload: body,
    });
  const emailNow = async () => {
    const res = await call('values', {
      sessionId: session,
      url: URL,
      answerKeys: ['email', 'legal_name'],
      questionKeys: [],
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ answers: { key: string; value: string }[] }>();
    const by = Object.fromEntries(body.answers.map((a) => [a.key, a.value]));
    expect(by.legal_name).toBe('Ada Example');
    return by.email;
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app');
    const company = await seedStepFill(tdb, A, B);
    application = await newStepFillApp({ tdb, data, company }, A, 'JOB1', 'workable', 3);
    const db: Database = {
      withUserTx: (u, fn) => data.withUserTx(u, (tx) => fn(tx)),
      ping: () => Promise.resolve(),
    };
    const stepFill = createStepFillService({
      db,
      keys: {
        get: () => {
          keyCalls += 1;
          return Promise.resolve(key);
        },
      },
      tenants: [FAKE],
      terms: SOURCE,
    });
    app = await buildApp(testDeps({ db, stepFill }));
    await openFillSwitchForOwnerForTest(tdb, {
      entry: ENTRY,
      registerVersion: 'fill-terms-v1',
      owner: A,
    });
    session = (await call('open', { url: URL })).json<{ sessionId: string }>().sessionId;
    await call('notice', { system: 'workable', version: 'fill-notice-v1' });
  });

  afterAll(async () => {
    await app.close();
    await data.close();
    await tdb.drop();
  });

  it('T-754 AC 2: with no choice made, the form gets the plain address and no key is read', async () => {
    expect(await emailNow()).toBe('a@x.test');
    expect(keyCalls).toBe(0);
  });

  it('T-754 AC 2: forwarding gives the tagged address of the profile, and the plain one without a profile', async () => {
    await data.withUserTx(A, (tx) => setReplyAddressChoice(tx, A, 'forwarding'));
    expect(await emailNow()).toBe('a@x.test');
    const profile = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO profiles (user_id, name) VALUES ($1, 'P') RETURNING id",
        [A],
      )
    ).rows[0]?.id;
    await tdb.pool.query('UPDATE applications SET profile_id = $2 WHERE id = $1', [
      application,
      profile,
    ]);
    expect(await emailNow()).toBe('a+jobs@x.test');
    expect(keyCalls).toBe(0);
  });

  it('T-754 AC 2: our address for replies is opened with the key after the transaction, for its owner', async () => {
    const id = randomUUID();
    await data.withUserTx(A, async (tx) => {
      await claimMailAddress(tx, {
        id,
        userId: A,
        way: 'application',
        domain: 'replies.example.test',
        encAddress: encryptField(key, mailAddressRef(A, id), OURS),
        addressHash: 'ab'.repeat(32),
        mailboxHash: null,
      });
      await setReplyAddressChoice(tx, A, 'application');
    });
    expect(await emailNow()).toBe(OURS);
    expect(keyCalls).toBe(1);
    // A board whose form refused our addresses gets the plain one (T-1014 part 2c).
    const refusal = `mail_address_refusals WHERE board_id = (
      SELECT j.board_id FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.id = $1)`;
    await tdb.pool.query(
      `INSERT INTO mail_address_refusals (board_id, way, domain)
       SELECT j.board_id, 'application', 'replies.example.test'
         FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.id = $1`,
      [application],
    );
    expect(await emailNow()).toBe('a@x.test');
    await tdb.pool.query(`DELETE FROM ${refusal}`, [application]);
    expect(await emailNow()).toBe(OURS);
    expect(keyCalls).toBe(2);
    // A closed address takes no mail: the choice falls back to the plain address.
    await tdb.pool.query(
      `UPDATE mail_addresses SET state = 'closed', closed_at = now() WHERE id = $1`,
      [id],
    );
    expect(await emailNow()).toBe('a@x.test');
    expect(keyCalls).toBe(2);
  });
});
