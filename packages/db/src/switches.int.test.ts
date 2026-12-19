/**
 * T-510 CO-8: global kill switches. Only an operator under the `ops_switch` scope can turn one; the
 * app role can only read; a user override never counts; every change is audited.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from './client.js';
import {
  anySwitchOn,
  getExtensionMinVersion,
  setExtensionMinVersion,
  setGlobalSwitch,
} from './switches.js';
import { withSystemTx, withUserTx } from './tx.js';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('T-510 CO-8 global switches', () => {
  let tdb: TestDatabase;
  let db: Database;
  const user = randomUUID();
  const staff = `support:${randomUUID()}`;
  const ops = { scope: 'ops_switch' as const, reason: 'incident', traceId: 'trace-ops' };
  const turn = (key: 'agents.kill.outreach' | 'auto.kill', on: boolean) =>
    withSystemTx(db, ops, (tx) => setGlobalSwitch(tx, { key, on, actor: staff, traceId: 't1' }));
  const read = (keys: Parameters<typeof anySwitchOn>[1]) =>
    withUserTx(db, user, (tx) => anySwitchOn(tx, keys));

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = createDatabase(tdb.pool);
    await tdb.pool.query(
      "INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'wos_u', 'u@x.test')",
      [user],
    );
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('is off until an operator turns it on, then off again', async () => {
    expect(await read(['agents.kill.all', 'agents.kill.outreach'])).toBe(false);
    await turn('agents.kill.outreach', true);
    expect(await read(['agents.kill.all', 'agents.kill.outreach'])).toBe(true);
    expect(await read(['agents.kill.all', 'agents.kill.content'])).toBe(false);
    await turn('agents.kill.outreach', false);
    expect(await read(['agents.kill.outreach'])).toBe(false);
  });

  it('audits every change with the operator, the switch and the incident reason', async () => {
    await turn('auto.kill', true);
    const rows = await tdb.pool.query(
      "SELECT actor, action, target_id, reason FROM audit_events WHERE action IN ('agent.kill_switch', 'ops.switch') ORDER BY created_at, id",
    );
    expect(rows.rows).toEqual([
      {
        actor: staff,
        action: 'agent.kill_switch',
        target_id: 'agents.kill.outreach=on',
        reason: 'incident',
      },
      {
        actor: staff,
        action: 'agent.kill_switch',
        target_id: 'agents.kill.outreach=off',
        reason: 'incident',
      },
      { actor: staff, action: 'ops.switch', target_id: 'auto.kill=on', reason: 'incident' },
    ]);
  });

  it('a user override does not turn a switch off', async () => {
    await tdb.pool.query(
      "INSERT INTO feature_flag_overrides (user_id, flag_key, value) VALUES ($1, 'auto.kill', 'false')",
      [user],
    );
    expect(await read(['auto.kill'])).toBe(true);
  });

  it('the app role cannot write a switch, and unknown keys or actors are refused', async () => {
    await expect(
      withUserTx(db, user, (tx) =>
        setGlobalSwitch(tx, { key: 'auto.kill', on: false, actor: staff, traceId: 't' }),
      ),
    ).rejects.toThrow();
    await expect(
      withSystemTx(db, ops, (tx) =>
        setGlobalSwitch(tx, {
          key: 'auto.kil' as 'auto.kill',
          on: true,
          actor: staff,
          traceId: 't',
        }),
      ),
    ).rejects.toThrow('unknown global switch');
    await expect(
      withSystemTx(db, ops, (tx) =>
        setGlobalSwitch(tx, { key: 'auto.kill', on: false, actor: 'system:x', traceId: 't' }),
      ),
    ).rejects.toThrow('actor');
    expect(await read(['auto.kill'])).toBe(true);
  });

  it('stores the minimum extension version, readable by the app, audited, and clearable (CO-8 part 2)', async () => {
    const setMin = (version: string | null) =>
      withSystemTx(db, ops, (tx) =>
        setExtensionMinVersion(tx, { version, actor: staff, traceId: 't2' }),
      );
    const readMin = () => withUserTx(db, user, (tx) => getExtensionMinVersion(tx));
    expect(await readMin()).toBeNull();
    await setMin('1.4.0');
    expect(await readMin()).toBe('1.4.0');
    await setMin(null);
    expect(await readMin()).toBeNull();
    await expect(setMin('1.4.0; drop')).rejects.toThrow('dotted integers');
    await expect(
      withSystemTx(db, ops, (tx) =>
        setExtensionMinVersion(tx, { version: '2.0.0', actor: 'bob', traceId: 't3' }),
      ),
    ).rejects.toThrow('actor');
    const rows = await tdb.pool.query(
      "SELECT actor, target_id FROM audit_events WHERE target_id LIKE 'extension.min_version=%' ORDER BY created_at, id",
    );
    expect(rows.rows).toEqual([
      { actor: staff, target_id: 'extension.min_version=1.4.0' },
      { actor: staff, target_id: 'extension.min_version=none' },
    ]);
    // A stored value that is not a version reads as an error, so the API fails closed.
    await tdb.pool.query(
      "UPDATE feature_flags SET default_value = '\"latest\"'::jsonb WHERE key = 'extension.min_version'",
    );
    await expect(readMin()).rejects.toThrow('bad extension.min_version');
  });
});
