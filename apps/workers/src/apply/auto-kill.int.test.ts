/**
 * T-510 CO-8: SubmitGate reads the real `auto.kill` switch. Turning it on stops every Auto submit
 * (fixture mode here: tests never submit to an employer), a user override does not turn it off,
 * and a read failure refuses.
 */
import { randomUUID } from 'node:crypto';
import { createSubmitGate } from '@autopilot/ats-core';
import { isAutoKilled, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDbAutoKill } from './auto-kill.js';

describe.skipIf(DATABASE_URL === undefined)('T-510 auto.kill at SubmitGate', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const user = randomUUID();
  const quiet = { info: () => undefined, warn: () => undefined };
  const fixture = 'http://127.0.0.1:4100/greenhouse/acme/jobs/1';
  const check = (autoKilled = createDbAutoKill(data, user)) =>
    createSubmitGate({
      approvalCheck: () => Promise.resolve({ covered: true }),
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
  // The operator write path (ops role, definer writer) is tested in packages/db; here the row is
  // set directly so this test only exercises the reader.
  const turn = (on: boolean) =>
    tdb.pool.query(
      `INSERT INTO feature_flags (key, description, default_value) VALUES ('auto.kill', 'test', $1::jsonb)
       ON CONFLICT (key) DO UPDATE SET default_value = EXCLUDED.default_value`,
      [JSON.stringify(on)],
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 2 });
    await tdb.pool.query(
      "INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'wos_k', 'k@x.test')",
      [user],
    );
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('allows while off, refuses while on (even with a user override), allows once off', async () => {
    expect(await check()).toMatchObject({ allowed: true, mode: 'fixture' });
    await turn(true);
    await tdb.pool.query(
      "INSERT INTO feature_flag_overrides (user_id, flag_key, value) VALUES ($1, 'auto.kill', 'false')",
      [user],
    );
    expect(await check()).toMatchObject({ allowed: false, reason: 'kill_switch_on' });
    expect(await data.withUserTx(user, (tx) => isAutoKilled(tx))).toBe(true);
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
      reason: 'kill_switch_unreadable',
    });
  });
});
