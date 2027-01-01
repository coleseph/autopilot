/**
 * T-510 CO-8: global kill switches. Only an operator (role `autopilot_ops`, scope `ops_switch`,
 * through the definer writer `app_set_global_flag`) can turn one; the app and worker roles can only
 * read; a user override never counts; every change is audited.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import {
  anySwitchOn,
  getExtensionMinVersion,
  getMobileMinVersions,
  setExtensionMinVersion,
  setMobileMinVersion,
  setGlobalSwitch,
} from './switches.js';
import { withGlobalReadTx, withOpsTx, withSystemTx, withUserTx } from './tx.js';
import {
  asRole,
  createTestDatabase,
  sqlState,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
describe.skipIf(DATABASE_URL === undefined)('T-510 CO-8 global switches', () => {
  let tdb: TestDatabase;
  let db: Database;
  let odb: Database;
  // System scopes run on the worker login: the app login cannot SET ROLE autopilot_worker.
  let wdb: Database;
  const user = randomUUID();
  const staff = `support:${randomUUID()}`;
  const ops = { reason: 'incident', trace: testTraceOrigin() };
  const turn = (key: 'agents.kill.outreach' | 'auto.kill', on: boolean) =>
    withOpsTx(odb, ops, (tx) =>
      setGlobalSwitch(tx, { key, on, actor: staff, traceId: testTraceOrigin().traceId }),
    );
  const read = (keys: Parameters<typeof anySwitchOn>[1]) =>
    withUserTx(db, user, (tx) => anySwitchOn(tx, keys));

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    odb = await loginDatabase(tdb, 'ops');
    wdb = await loginDatabase(tdb, 'worker');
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
      withOpsTx(odb, ops, (tx) =>
        setGlobalSwitch(tx, {
          key: 'auto.kil' as 'auto.kill',
          on: true,
          actor: staff,
          traceId: 't',
        }),
      ),
    ).rejects.toThrow('unknown global switch');
    await expect(
      withOpsTx(odb, ops, (tx) =>
        setGlobalSwitch(tx, {
          key: 'auto.kill',
          on: false,
          actor: 'system:x',
          traceId: testTraceOrigin().traceId,
        }),
      ),
    ).rejects.toThrow('actor');
    expect(await read(['auto.kill'])).toBe(true);
  });

  it('no role but autopilot_ops can write feature_flags, even the worker (migration 0047)', async () => {
    const staffId = staff.slice('support:'.length);
    const call = `SELECT app_set_global_flag('auto.kill', 'false'::jsonb, '${staffId}', 't')`;
    for (const role of ['autopilot_app', 'autopilot_worker'] as const) {
      await asRole(tdb.pool, role, user, async (c) => {
        await c.query("SELECT set_config('app.system_scope', 'ops_switch', true)");
        expect(
          await sqlState(
            c,
            "UPDATE feature_flags SET default_value = 'false' WHERE key = 'auto.kill'",
          ),
        ).toBe('42501');
        expect(await sqlState(c, "INSERT INTO feature_flags (key) VALUES ('auto.kill.x')")).toBe(
          '42501',
        );
        expect(await sqlState(c, "DELETE FROM feature_flags WHERE key = 'auto.kill'")).toBe(
          '42501',
        );
        expect(await sqlState(c, call)).toBe('42501');
      });
    }
    // The worker's system transaction for the scope is no way in either.
    await expect(
      withSystemTx(wdb, { scope: 'ops_switch', reason: 'r', trace: testTraceOrigin() }, (tx) =>
        setGlobalSwitch(tx, {
          key: 'auto.kill',
          on: false,
          actor: staff,
          traceId: testTraceOrigin().traceId,
        }),
      ),
    ).rejects.toThrow();
    expect(await read(['auto.kill'])).toBe(true);
  });

  it('the ops role writes only through the function, which checks scope, key and value', async () => {
    const staffId = staff.slice('support:'.length);
    const client = await tdb.pool.connect();
    const state = async (q: string) => {
      await client.query('SAVEPOINT s');
      try {
        await client.query(q);
        await client.query('RELEASE SAVEPOINT s');
        return null;
      } catch (e) {
        await client.query('ROLLBACK TO SAVEPOINT s');
        return (e as { code?: string; message?: string }).message ?? 'error';
      }
    };
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE autopilot_ops');
      expect(
        await state("UPDATE feature_flags SET default_value = 'false' WHERE key = 'auto.kill'"),
      ).toMatch('permission denied');
      expect(
        await state(`SELECT app_set_global_flag('auto.kill', 'false', '${staffId}', 't')`),
      ).toMatch('ops_switch scope required');
      await client.query("SELECT set_config('app.system_scope', 'ops_switch', true)");
      expect(
        await state(`SELECT app_set_global_flag('signup.enabled', 'true', '${staffId}', 't')`),
      ).toMatch('unknown global flag');
      expect(
        await state(`SELECT app_set_global_flag('auto.kill', '"off"', '${staffId}', 't')`),
      ).toMatch('true or false');
      expect(
        await state(
          `SELECT app_set_global_flag('sessions.not_before', '"yesterday"', '${staffId}', 't')`,
        ),
      ).toMatch('ISO UTC time');
      expect(
        await state(
          `SELECT app_set_global_flag('extension.min_version', '"1.x"', '${staffId}', 't')`,
        ),
      ).toMatch('dotted version');
      expect(
        await state(`SELECT app_set_global_flag('auto.kill', 'false', '${staffId}', 'bad trace!')`),
      ).toMatch('trace');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    expect(await read(['auto.kill'])).toBe(true);
  });

  it('stores the minimum extension version, readable by the app, audited, and clearable (CO-8 part 2)', async () => {
    const setMin = (version: string | null) =>
      withOpsTx(odb, ops, (tx) =>
        setExtensionMinVersion(tx, { version, actor: staff, traceId: testTraceOrigin().traceId }),
      );
    const readMin = () => withGlobalReadTx(db, (tx) => getExtensionMinVersion(tx));
    expect(await readMin()).toBeNull();
    await setMin('1.4.0');
    expect(await readMin()).toBe('1.4.0');
    await setMin(null);
    expect(await readMin()).toBeNull();
    await expect(setMin('1.4.0; drop')).rejects.toThrow('dotted integers');
    await expect(
      withOpsTx(odb, ops, (tx) =>
        setExtensionMinVersion(tx, {
          version: '2.0.0',
          actor: 'bob',
          traceId: testTraceOrigin().traceId,
        }),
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

  it('T-914 AC 3: stores the minimum phone version per platform, only through the definer function', async () => {
    const set = (platform: 'ios' | 'android', version: string | null) =>
      withOpsTx(odb, ops, (tx) =>
        setMobileMinVersion(tx, {
          platform,
          version,
          actor: staff,
          traceId: testTraceOrigin().traceId,
        }),
      );
    const read = () => withGlobalReadTx(db, (tx) => getMobileMinVersions(tx));
    expect(await read()).toEqual({ ios: null, android: null });
    await set('ios', '2.1.0');
    await set('android', '1.9');
    expect(await read()).toEqual({ ios: '2.1.0', android: '1.9' });
    await set('ios', null);
    expect(await read()).toEqual({ ios: null, android: '1.9' });
    await expect(set('ios', '2.0; drop')).rejects.toThrow('dotted integers');
    const rows = await tdb.pool.query(
      "SELECT actor, target_id FROM audit_events WHERE target_id LIKE 'mobile.min_version.%' ORDER BY created_at, id",
    );
    expect(rows.rows).toEqual([
      { actor: staff, target_id: 'mobile.min_version.ios=2.1.0' },
      { actor: staff, target_id: 'mobile.min_version.android=1.9' },
      { actor: staff, target_id: 'mobile.min_version.ios=none' },
    ]);

    // The function refuses another platform and a bad value; no role writes the row directly.
    const staffId = staff.slice('support:'.length);
    const client = await tdb.pool.connect();
    const state = async (q: string) => {
      await client.query('SAVEPOINT s');
      try {
        await client.query(q);
        await client.query('RELEASE SAVEPOINT s');
        return null;
      } catch (e) {
        await client.query('ROLLBACK TO SAVEPOINT s');
        return (e as { message?: string }).message ?? 'error';
      }
    };
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE autopilot_ops');
      expect(
        await state(
          "UPDATE feature_flags SET default_value = '\"0.0.1\"' WHERE key = 'mobile.min_version.android'",
        ),
      ).toMatch('permission denied');
      await client.query("SELECT set_config('app.system_scope', 'ops_switch', true)");
      expect(
        await state(
          `SELECT app_set_global_flag('mobile.min_version.web', '"1.0"', '${staffId}', 't')`,
        ),
      ).toMatch('unknown global flag');
      expect(
        await state(
          `SELECT app_set_global_flag('mobile.min_version.ios', '"1.x"', '${staffId}', 't')`,
        ),
      ).toMatch('dotted version');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    // A stored value that is not a version reads as an error, so the API fails closed.
    await tdb.pool.query(
      "UPDATE feature_flags SET default_value = '\"latest\"'::jsonb WHERE key = 'mobile.min_version.android'",
    );
    await expect(read()).rejects.toThrow('bad mobile.min_version.android');
  });

  it('T-934: the native push kill switch is an allowlisted switch, audited like the others', async () => {
    await withOpsTx(odb, ops, (tx) =>
      setGlobalSwitch(tx, {
        key: 'notify.native_push.kill',
        on: true,
        actor: staff,
        traceId: testTraceOrigin().traceId,
      }),
    );
    expect(await read(['notify.native_push.kill'])).toBe(true);
    const rows = await tdb.pool.query(
      "SELECT action, target_id FROM audit_events WHERE target_id LIKE 'notify.native_push.kill=%'",
    );
    expect(rows.rows).toEqual([{ action: 'ops.switch', target_id: 'notify.native_push.kill=on' }]);
  });

  it('T-933: the two purchase link switches are allowlisted and audited, one per platform', async () => {
    for (const key of ['billing.links.off.ios', 'billing.links.off.android'] as const) {
      await withOpsTx(odb, ops, (tx) =>
        setGlobalSwitch(tx, { key, on: true, actor: staff, traceId: testTraceOrigin().traceId }),
      );
    }
    expect(await read(['billing.links.off.ios'])).toBe(true);
    expect(await read(['billing.links.off.android'])).toBe(true);
    await withOpsTx(odb, ops, (tx) =>
      setGlobalSwitch(tx, {
        key: 'billing.links.off.ios',
        on: false,
        actor: staff,
        traceId: testTraceOrigin().traceId,
      }),
    );
    expect(await read(['billing.links.off.ios'])).toBe(false);
    expect(await read(['billing.links.off.android'])).toBe(true);
    const rows = await tdb.pool.query(
      "SELECT action, target_id FROM audit_events WHERE target_id LIKE 'billing.links.off.%' ORDER BY target_id, created_at, id",
    );
    expect(rows.rows).toEqual([
      { action: 'ops.switch', target_id: 'billing.links.off.android=on' },
      { action: 'ops.switch', target_id: 'billing.links.off.ios=off' },
      { action: 'ops.switch', target_id: 'billing.links.off.ios=on' },
    ]);
  });

  it('T-863: start_chat is off without a row, and an operator opens and closes it on the record', async () => {
    const turn = (on: boolean) =>
      withOpsTx(odb, ops, (tx) =>
        setGlobalSwitch(tx, {
          key: 'start_chat',
          on,
          actor: staff,
          traceId: testTraceOrigin().traceId,
        }),
      );
    expect(await read(['start_chat'])).toBe(false);
    await turn(true);
    expect(await read(['start_chat'])).toBe(true);
    await turn(false);
    expect(await read(['start_chat'])).toBe(false);
    const rows = await tdb.pool.query(
      "SELECT actor, target_id FROM audit_events WHERE target_id LIKE 'start_chat=%' ORDER BY created_at, id",
    );
    expect(rows.rows).toEqual([
      { actor: staff, target_id: 'start_chat=on' },
      { actor: staff, target_id: 'start_chat=off' },
    ]);
  });
});
