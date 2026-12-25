/**
 * T-510 CO-8 part 3: bulk revocation floors. Only an operator (`withOpsTx`, definer writer) can set
 * one; the app role can only read; every change is audited; a malformed value fails closed.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import { getNotBeforeFloors, setNotBefore, type NotBeforeKey } from './not-before.js';
import { withGlobalReadTx, withOpsTx, withUserTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
describe.skipIf(DATABASE_URL === undefined)('T-510 CO-8 bulk revocation floors', () => {
  let tdb: TestDatabase;
  let db: Database;
  let odb: Database;
  const user = randomUUID();
  const staff = `support:${randomUUID()}`;
  const ops = { reason: 'incident', trace: testTraceOrigin() };
  const set = (key: NotBeforeKey, at: Date | null, actor = staff) =>
    withOpsTx(odb, ops, (tx) =>
      setNotBefore(tx, { key, at, actor, traceId: testTraceOrigin().traceId }),
    );
  const read = () => withUserTx(db, user, (tx) => getNotBeforeFloors(tx));
  const readGlobal = () => withGlobalReadTx(db, (tx) => getNotBeforeFloors(tx));
  const T = new Date('2026-12-19T10:00:00.000Z');

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    odb = await loginDatabase(tdb, 'ops');
    await tdb.pool.query(
      "INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'wos_u', 'u@x.test')",
      [user],
    );
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('has no floors until an operator sets one, and clears back to none', async () => {
    expect(await read()).toEqual({ sessions: null, pairings: null });
    await set('sessions.not_before', T);
    expect(await read()).toEqual({ sessions: T, pairings: null });
    await set('pairings.not_before', T);
    await set('sessions.not_before', null);
    expect(await read()).toEqual({ sessions: null, pairings: T });
    // The API reads them in a read-only, user-less app transaction (no audit row per read).
    expect(await readGlobal()).toEqual({ sessions: null, pairings: T });
    const audits = await tdb.pool.query(
      "SELECT count(*)::int AS n FROM audit_events WHERE action = 'system_scope.use'",
    );
    expect(audits.rows[0]).toEqual({ n: 0 });
  });

  it('audits every change with the operator, the floor and the incident reason', async () => {
    const rows = await tdb.pool.query(
      "SELECT actor, target_id, reason FROM audit_events WHERE action = 'ops.switch' ORDER BY created_at, id",
    );
    expect(rows.rows).toEqual([
      { actor: staff, target_id: `sessions.not_before=${T.toISOString()}`, reason: 'incident' },
      { actor: staff, target_id: `pairings.not_before=${T.toISOString()}`, reason: 'incident' },
      { actor: staff, target_id: 'sessions.not_before=none', reason: 'incident' },
    ]);
  });

  it('the app role cannot set a floor; unknown keys and non-staff actors are refused', async () => {
    await expect(
      withUserTx(db, user, (tx) =>
        setNotBefore(tx, { key: 'pairings.not_before', at: null, actor: staff, traceId: 't' }),
      ),
    ).rejects.toThrow();
    await expect(set('users.not_before' as NotBeforeKey, T)).rejects.toThrow('unknown');
    await expect(set('pairings.not_before', null, 'system:x')).rejects.toThrow('actor');
    expect((await read()).pairings).toEqual(T);
  });

  it('a malformed stored floor throws rather than reading as none', async () => {
    await tdb.pool.query(
      `UPDATE feature_flags SET default_value = '"yesterday"'::jsonb WHERE key = 'pairings.not_before'`,
    );
    await expect(read()).rejects.toThrow('malformed');
  });
});
