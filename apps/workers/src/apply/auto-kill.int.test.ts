/**
 * T-510 CO-8: the SubmitGate reads the real `auto.kill` switch. An operator turning it on stops
 * every Auto submit (fixture mode here: tests never submit to an employer), a user override does
 * not turn it off, and a read failure refuses.
 */
import { randomUUID } from 'node:crypto';
import { createSubmitGate } from '@autopilot/ats-core';
import {
  createDataAccess,
  createOpsDataAccess,
  setGlobalSwitch,
  type DataAccess,
  type OpsDataAccess,
} from '@autopilot/db';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDbAutoKill } from './auto-kill.js';

describe.skipIf(DATABASE_URL === undefined)('T-510 auto.kill at SubmitGate', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let ops: OpsDataAccess;
  const user = randomUUID();
  const staff = `support:${randomUUID()}`;
  const quiet = { info: () => undefined, warn: () => undefined };
  const fixture = 'http://127.0.0.1:4100/greenhouse/acme/jobs/1';
  const check = (autoKilled = createDbAutoKill(data, user)) =>
    createSubmitGate({
      autoKilled,
      laneRecheck: () => Promise.resolve({ lane: 'auto', policyVersion: 'p1' }),
      deployment: { env: 'test', isProd: false, reasons: ['test'] },
      logger: quiet,
    }).check({
      applicationId: randomUUID(),
      traceId: 't',
      targetUrl: fixture,
      challengePresent: false,
    });
  const turn = (on: boolean) =>
    ops.withOpsTx({ reason: 'incident', traceId: 'ops' }, (tx) =>
      setGlobalSwitch(tx, { key: 'auto.kill', on, actor: staff, traceId: 'ops' }),
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = createDataAccess({
      connectionString: new URL(`/${tdb.name}`, DATABASE_URL).href,
      max: 2,
    });
    ops = createOpsDataAccess({
      connectionString: new URL(`/${tdb.name}`, DATABASE_URL).href,
      max: 1,
    });
    await tdb.pool.query(
      "INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'wos_k', 'k@x.test')",
      [user],
    );
  });
  afterAll(async () => {
    await data.close();
    await ops.close();
    await tdb.drop();
  });

  it('allows while off, refuses while on (even with a user override), allows again once off', async () => {
    expect(await check()).toMatchObject({ allowed: true, mode: 'fixture' });
    await turn(true);
    await tdb.pool.query(
      "INSERT INTO feature_flag_overrides (user_id, flag_key, value) VALUES ($1, 'auto.kill', 'false')",
      [user],
    );
    expect(await check()).toMatchObject({ allowed: false, reason: 'auto_killed' });
    await turn(false);
    expect(await check()).toMatchObject({ allowed: true });
  });

  it('refuses when the switch cannot be read', async () => {
    const broken = createDbAutoKill(
      { withUserTx: () => Promise.reject(new Error('db down')) },
      user,
    );
    expect(await check(broken)).toMatchObject({
      allowed: false,
      reason: 'kill_switch_unavailable',
    });
  });
});
