/** Unsubscribe tokens, email suppression and soft bounces (T-717 part 1, migration 0055). */
import { randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SYSTEM_SCOPES } from './scopes.js';
import {
  asRole,
  createTestDatabase,
  sqlState,
  DATABASE_URL,
  type TestDatabase,
} from './__tests__/db.js';

const h = (): Buffer => randomBytes(32);

describe.skipIf(DATABASE_URL === undefined)('T-717 notify definers', () => {
  let tdb: TestDatabase;
  const alice = randomUUID();
  const bob = randomUUID();

  const asWorker = <T>(
    scope: string,
    user: string | null,
    fn: (c: pg.PoolClient) => Promise<T>,
  ): Promise<T> =>
    asRole(tdb.pool, 'autopilot_worker', user, async (c) => {
      await c.query("SELECT set_config('app.system_scope', $1, true)", [scope]);
      return fn(c);
    });

  /**
   * Redeems a link the way the API does: system scope notification_unsubscribe and no user. The
   * session's own scope and user are put back afterwards so the test can read what changed.
   */
  const unsub = async (c: pg.PoolClient, token: Buffer, kind: string) => {
    const was = await c.query<{ s: string; u: string }>(
      "SELECT current_setting('app.system_scope', true) AS s, current_setting('app.user_id', true) AS u",
    );
    await c.query("SELECT set_config('app.system_scope', 'notification_unsubscribe', true)");
    await c.query("SELECT set_config('app.user_id', '', true)");
    try {
      return await c.query<{ ok: boolean }>('SELECT notify_unsubscribe($1, $2) AS ok', [
        token,
        kind,
      ]);
    } finally {
      await c.query("SELECT set_config('app.system_scope', $1, true)", [was.rows[0]?.s ?? '']);
      await c.query("SELECT set_config('app.user_id', $1, true)", [was.rows[0]?.u ?? '']);
    }
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    for (const [id, n] of [
      [alice, 'a'],
      [bob, 'b'],
    ] as const)
      await tdb.pool.query(
        "INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3 || '@x.test')",
        [id, `wos_n_${n}`, n],
      );
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('registers the new system scope with no subject', () => {
    expect(SYSTEM_SCOPES.notification_suppress.subject).toBe('none');
  });

  it('keeps the tables out of reach of the app and worker roles', async () => {
    for (const role of ['autopilot_app', 'autopilot_worker'] as const) {
      await asRole(tdb.pool, role, alice, async (c) => {
        for (const t of [
          'notification_unsubscribe_tokens',
          'email_suppressions',
          'email_soft_bounces',
        ])
          expect(await sqlState(c, `SELECT 1 FROM ${t}`)).toBe('42501');
      });
    }
  });

  it('derives, registers and rotates one token per user', async () => {
    const token = h();
    await asWorker('notification_send', alice, async (c) => {
      const g = await c.query<{ g: number }>('SELECT notify_unsub_generation() AS g');
      expect(g.rows[0]?.g).toBe(1);
      const again = await c.query<{ g: number }>('SELECT notify_unsub_generation() AS g');
      expect(again.rows[0]?.g).toBe(1);
      const stale = await c.query<{ ok: boolean }>('SELECT notify_unsub_register($1, 2, 1) AS ok', [
        h(),
      ]);
      expect(stale.rows[0]?.ok).toBe(false);
      const ok = await c.query<{ ok: boolean }>('SELECT notify_unsub_register($1, 1, 1) AS ok', [
        token,
      ]);
      expect(ok.rows[0]?.ok).toBe(true);
      expect(await sqlState(c, 'SELECT notify_unsub_register($1, 1, 1)', [Buffer.alloc(5)])).toBe(
        '23514',
      );
    });
  });

  it('refuses token upkeep without the scope or without a user', async () => {
    await asRole(tdb.pool, 'autopilot_worker', alice, async (c) => {
      expect(await sqlState(c, 'SELECT notify_unsub_generation()')).toBe('42501');
    });
    await asWorker('notification_send', null, async (c) => {
      expect(await sqlState(c, 'SELECT notify_unsub_generation()')).toBe('42501');
    });
  });

  it('unsubscribes one kind, then everything; always answers true; audits with actor link', async () => {
    const token = h();
    // Seed the token and the user's prefs inside one rolled-back transaction as the worker.
    await asWorker('notification_send', alice, async (c) => {
      await c.query('SELECT notify_unsub_generation()');
      await c.query('SELECT notify_unsub_register($1, 1, 1)', [token]);
      await c.query(
        'INSERT INTO user_settings (user_id, notification_prefs) VALUES ($1, \'{"digestHour": 7}\')',
        [alice],
      );
      const one = await unsub(c, token, 'digest');
      expect(one.rows[0]?.ok).toBe(true);
      const p1 = await c.query<{
        p: { kinds: Record<string, { email: boolean }>; digestHour: number };
      }>('SELECT notification_prefs AS p FROM user_settings WHERE user_id = $1', [alice]);
      expect(p1.rows[0]?.p.kinds.digest).toEqual({ email: false });
      expect(p1.rows[0]?.p.kinds.needs_you).toBeUndefined();
      expect(p1.rows[0]?.p.digestHour).toBe(7);
      await unsub(c, token, 'bogus');
      const p2 = await c.query<{ p: { kinds: Record<string, { email: boolean }> } }>(
        'SELECT notification_prefs AS p FROM user_settings WHERE user_id = $1',
        [alice],
      );
      expect(Object.keys(p2.rows[0]?.p.kinds ?? {}).sort()).toEqual([
        'digest',
        'interview',
        'needs_you',
        'new_matches',
        'ready_on_computer',
        'status_change',
      ]);
      for (const k of Object.values(p2.rows[0]?.p.kinds ?? {})) expect(k.email).toBe(false);
      const audit = await c.query<{ actor: string; action: string; target_id: string }>(
        "SELECT actor, action, target_id FROM audit_events WHERE action = 'notify.unsubscribed' ORDER BY created_at",
      );
      expect(audit.rows.map((r) => [r.actor, r.target_id])).toEqual([
        ['link', 'digest'],
        ['link', 'all'],
      ]);
      // An unknown token changes nothing and still answers true.
      const unknown = await unsub(c, h(), 'all');
      expect(unknown.rows[0]?.ok).toBe(true);
      const junk = await unsub(c, Buffer.alloc(3), 'all');
      expect(junk.rows[0]?.ok).toBe(true);
    });
  });

  it('creates the settings row when the user never saved one', async () => {
    const token = h();
    await asWorker('notification_send', bob, async (c) => {
      await c.query('SELECT notify_unsub_generation()');
      await c.query('SELECT notify_unsub_register($1, 1, 1)', [token]);
      await unsub(c, token, 'needs_you');
      const p = await c.query<{ p: unknown }>(
        'SELECT notification_prefs AS p FROM user_settings WHERE user_id = $1',
        [bob],
      );
      expect(p.rows[0]?.p).toEqual({ kinds: { needs_you: { email: false } } });
    });
  });

  it('a rotated token matches nothing', async () => {
    const token = h();
    await asWorker('notification_send', alice, async (c) => {
      await c.query('SELECT notify_unsub_generation()');
      await c.query('SELECT notify_unsub_register($1, 1, 1)', [token]);
      await c.query('SELECT notify_unsub_rotate()');
      await unsub(c, token, 'all');
      const n = await c.query("SELECT 1 FROM audit_events WHERE action = 'notify.unsubscribed'");
      expect(n.rowCount).toBe(0);
    });
  });

  it('suppresses on a hard bounce, idempotently, and audits the reason only', async () => {
    const addr = h();
    await asWorker('notification_suppress', null, async (c) => {
      const first = await c.query<{ n: boolean }>(
        "SELECT notify_suppress($1, 'hard_bounce', $2, 1) AS n",
        [addr, h()],
      );
      expect(first.rows[0]?.n).toBe(true);
      const second = await c.query<{ n: boolean }>(
        "SELECT notify_suppress($1, 'complaint', NULL, 1) AS n",
        [addr],
      );
      expect(second.rows[0]?.n).toBe(false);
      await c.query('RESET ROLE');
      const audit = await c.query<{ reason: string; target_id: string | null; actor: string }>(
        "SELECT reason, target_id, actor FROM audit_events WHERE action = 'notify.suppressed'",
      );
      expect(audit.rows).toEqual([{ reason: 'hard_bounce', target_id: null, actor: 'system' }]);
      expect(await sqlState(c, "SELECT notify_suppress($1, 'staff', NULL, 1)", [h()])).toBe(
        '23514',
      );
    });
    // The write is visible to the send check, in the send scope; rolled back above, so seed again.
    await asWorker('notification_suppress', null, async (c) => {
      await c.query("SELECT notify_suppress($1, 'complaint', NULL, 1)", [addr]);
      await c.query("SELECT set_config('app.system_scope', 'notification_send', true)");
      await c.query("SELECT set_config('app.user_id', $1, true)", [alice]);
      const hit = await c.query<{ s: boolean }>('SELECT notify_is_suppressed($1) AS s', [
        [h(), addr],
      ]);
      expect(hit.rows[0]?.s).toBe(true);
      const miss = await c.query<{ s: boolean }>('SELECT notify_is_suppressed($1) AS s', [[h()]]);
      expect(miss.rows[0]?.s).toBe(false);
      expect(await sqlState(c, 'SELECT notify_is_suppressed($1)', [[]])).toBe('23514');
    });
  });

  it('suppresses an address after three soft bounces in seven days, not before', async () => {
    const addr = h();
    await asWorker('notification_suppress', null, async (c) => {
      const m = [h(), h(), h()];
      const r1 = await c.query<{ n: boolean }>('SELECT notify_soft_bounce($1, $2, 1) AS n', [
        addr,
        m[0],
      ]);
      // The same SES message again (a queue redelivery) adds nothing.
      await c.query('SELECT notify_soft_bounce($1, $2, 1)', [addr, m[0]]);
      await c.query('SELECT notify_soft_bounce($1, $2, 1)', [addr, m[0]]);
      const r2 = await c.query<{ n: boolean }>('SELECT notify_soft_bounce($1, $2, 1) AS n', [
        addr,
        m[1],
      ]);
      expect([r1.rows[0]?.n, r2.rows[0]?.n]).toEqual([false, false]);
      const r3 = await c.query<{ n: boolean }>('SELECT notify_soft_bounce($1, $2, 1) AS n', [
        addr,
        m[2],
      ]);
      expect(r3.rows[0]?.n).toBe(true);
      await c.query('RESET ROLE');
      const row = await c.query<{ reason: string }>(
        'SELECT reason FROM email_suppressions WHERE address_hash = $1',
        [addr],
      );
      expect(row.rows[0]?.reason).toBe('soft_bounce_repeat');
    });
  });

  it('keeps the previous two-argument soft bounce callable during a rollout (expand/contract)', async () => {
    const addr = h();
    await asWorker('notification_suppress', null, async (c) => {
      const out: (boolean | undefined)[] = [];
      for (let i = 0; i < 3; i += 1) {
        const r = await c.query<{ n: boolean }>('SELECT notify_soft_bounce($1, 1) AS n', [addr]);
        out.push(r.rows[0]?.n);
      }
      // The old form counts every call, as before; only the new form is idempotent per message.
      expect(out).toEqual([false, false, true]);
    });
  });

  it('refuses suppression calls from the wrong scope or the app role', async () => {
    await asWorker('notification_send', null, async (c) => {
      expect(await sqlState(c, "SELECT notify_suppress($1, 'hard_bounce', NULL, 1)", [h()])).toBe(
        '42501',
      );
      expect(await sqlState(c, 'SELECT notify_soft_bounce($1, $2, 1)', [h(), h()])).toBe('42501');
    });
    await asWorker('notification_suppress', alice, async (c) => {
      expect(await sqlState(c, "SELECT notify_suppress($1, 'hard_bounce', NULL, 1)", [h()])).toBe(
        '42501',
      );
    });
    await asRole(tdb.pool, 'autopilot_app', null, async (c) => {
      expect(await sqlState(c, "SELECT notify_suppress($1, 'hard_bounce', NULL, 1)", [h()])).toBe(
        '42501',
      );
      expect(await sqlState(c, 'SELECT notify_is_suppressed($1)', [[h()]])).toBe('42501');
    });
    await asRole(tdb.pool, 'autopilot_app', alice, async (c) => {
      // The user-session role no longer redeems links (migration 0056); the API's system role does.
      expect(await sqlState(c, "SELECT notify_unsubscribe($1, 'all')", [h()])).toBe('42501');
    });
    // Holding the worker role is not enough: only the API's redeem scope, with no user, may call it.
    await asWorker('notification_send', null, async (c) => {
      expect(await sqlState(c, "SELECT notify_unsubscribe($1, 'all')", [h()])).toBe('42501');
    });
    await asWorker('notification_unsubscribe', alice, async (c) => {
      expect(await sqlState(c, "SELECT notify_unsubscribe($1, 'all')", [h()])).toBe('42501');
    });
    await asWorker('notification_unsubscribe', null, async (c) => {
      const r = await c.query<{ ok: boolean }>("SELECT notify_unsubscribe($1, 'all') AS ok", [h()]);
      expect(r.rows[0]?.ok).toBe(true);
    });
  });
});
