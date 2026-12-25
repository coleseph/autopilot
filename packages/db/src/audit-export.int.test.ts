/**
 * CO-20 on real Postgres: the audit export functions return allowlisted, pseudonymised JSON lines
 * (no raw user id anywhere, no ip_hash), keep a fenced cursor, honour the lag, answer only the
 * `audit_export` scope, give the worker no table access, and lose the pseudonym key with the user.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  advanceAuditExport,
  readAuditExportBatch,
  readAuditExportCursor,
  reconcileAuditExport,
  type AuditExportStream,
} from './audit-export.js';
import { type Database } from './client.js';
import { withSystemTx } from './tx.js';
import {
  asRole,
  createTestDatabase,
  DATABASE_URL,
  sqlState,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
const SHA = 'a'.repeat(64);
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

describe.skipIf(DATABASE_URL === undefined)('audit export (CO-20)', () => {
  let tdb: TestDatabase;
  let db: Database;
  const alice = randomUUID();
  const bob = randomUUID();
  const staff = randomUUID();
  let day = 0;
  const q = (text: string, values: unknown[] = []) =>
    tdb.pool.query<Record<string, string | number | null>>(text, values);
  const run = <T>(fn: Parameters<typeof withSystemTx<T>>[2]) =>
    withSystemTx(db, { scope: 'audit_export', reason: 'test', trace: testTraceOrigin() }, fn);
  const nextDay = (): string => {
    day += 1;
    return `2026-02-${String(day).padStart(2, '0')}`;
  };
  const audit = async (
    userId: string | null,
    when: string,
    extra: {
      actor?: string;
      targetType?: string | null;
      targetId?: string | null;
      reason?: string | null;
    } = {},
  ): Promise<string> => {
    const r = await q(
      `INSERT INTO audit_events (user_id, actor, action, target_type, target_id, reason, ip_hash, created_at)
       VALUES ($1, $2, 'test.action', $3, $4, $5, '\\xdeadbeef', $6) RETURNING id`,
      [
        userId,
        extra.actor ?? (userId === null ? 'system' : `user:${userId}`),
        extra.targetType ?? null,
        extra.targetId ?? null,
        extra.reason ?? null,
        when,
      ],
    );
    return String(r.rows[0]?.['id']);
  };
  // Every system-scope use writes its own audit row (dated now), so reads leave the newest 15 minutes out.
  const batch = (stream: AuditExportStream, limit = 100, lag = 900) =>
    run((tx) => readAuditExportBatch(tx, stream, limit, lag));
  const advance = async (stream: AuditExportStream, rows: { id: string; at: string }[]) => {
    const cur = await run((tx) => readAuditExportCursor(tx, stream, 0));
    const last = rows[rows.length - 1];
    if (last === undefined) throw new Error('no rows');
    const days: Record<string, number> = {};
    for (const r of rows) days[r.at.slice(0, 10)] = (days[r.at.slice(0, 10)] ?? 0) + 1;
    return run((tx) =>
      advanceAuditExport(tx, {
        stream,
        expectedSeq: cur.seq,
        afterAt: last.at,
        afterId: last.id,
        sha256: SHA,
        days,
      }),
    );
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'worker');
    for (const [i, id] of [alice, bob].entries())
      await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_ax_${String(i)}`,
        `${String(i)}@ax.test`,
      ]);
    await q(
      "INSERT INTO staff_users (id, auth_subject, email, role) VALUES ($1, 's', 's@c.test', 'support')",
      [staff],
    );
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('computes HMAC-SHA-256 as RFC 4231 test case 2 says', async () => {
    const r = await q(
      "SELECT encode(app_audit_hmac('Jefe'::bytea, 'what do ya want for nothing?'::bytea), 'hex') AS h",
    );
    expect(r.rows[0]?.['h']).toBe(
      '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
    );
  });

  it('exports allowlisted lines with no raw user id anywhere, and never ip_hash', async () => {
    const d = nextDay();
    await audit(alice, `${d}T10:00:00Z`, {
      targetType: 'user',
      targetId: alice,
      reason: `by ${bob}`,
    });
    await audit(bob, `${d}T10:00:01Z`, {
      actor: `user:${alice}`,
      targetType: 'application',
      targetId: randomUUID(),
    });
    await audit(null, `${d}T10:00:02Z`, {
      targetType: 'user',
      targetId: randomUUID(),
      reason: 'user_request',
    });
    const rows = await batch('audit');
    expect(rows).toHaveLength(3);
    const text = JSON.stringify(rows);
    for (const id of [alice, bob]) expect(text).not.toContain(id);
    expect(text).not.toContain('deadbeef');
    expect(text).not.toContain('ip_hash');
    const [first, second, third] = rows.map((r) => r.line);
    expect(Object.keys(first ?? {}).sort()).toEqual(
      [
        'action',
        'actor',
        'at',
        'id',
        'reason',
        'stream',
        'subject',
        'target_id',
        'target_type',
        'trace_id',
        'v',
      ].sort(),
    );
    // A pseudonym is stable for one user and differs between users.
    expect(first?.['subject']).toMatch(/^u_[0-9a-f]{32}$/);
    expect(first?.['actor']).toBe(`user:${String(first?.['subject'])}`);
    expect(second?.['actor']).toBe(first?.['actor']);
    expect(first?.['target_id']).toBe(first?.['subject']);
    expect(second?.['subject']).not.toBe(first?.['subject']);
    expect(first?.['reason']).toBe(`by ${String(second?.['subject'])}`);
    // An application id is not a user id: it stays. The id of a user that no longer exists does not.
    expect(String(second?.['target_id'])).toMatch(UUID_RE);
    expect(third?.['target_id']).toBe('[erased]');
    expect(third?.['subject']).toBeNull();
    expect(rows.map((r) => r.at)).toEqual([...rows.map((r) => r.at)].sort());
    expect(rows[0]?.at).toBe(`${d}T10:00:00.000000Z`);
  });

  it('respects the lag, the limit and the cursor, which only a fenced advance moves', async () => {
    const d = nextDay();
    const ids = [
      await audit(alice, `${d}T09:00:00Z`),
      await audit(alice, `${d}T09:00:01Z`),
      await audit(alice, `${d}T09:00:02Z`),
    ];
    const fresh = await audit(alice, new Date().toISOString());
    expect((await batch('audit', 100, 900)).map((r) => r.id)).not.toContain(fresh);
    expect((await batch('audit', 100, 0)).map((r) => r.id)).toContain(fresh);
    // The earlier test's rows are still before the cursor: nothing moved yet.
    const all = await batch('audit', 100, 900);
    expect(all.length).toBe(6);
    expect((await batch('audit', 2, 900)).length).toBe(2);
    const first4 = all.slice(0, 4);
    const cur0 = await run((tx) => readAuditExportCursor(tx, 'audit', 900));
    expect(cur0.seq).toBe(0);
    expect(cur0.oldestPendingSeconds).toBeGreaterThan(0);
    expect(await advance('audit', first4)).toBe(true);
    // A writer that still believes the cursor is at seq 0 is refused and changes nothing.
    const stale = await run((tx) =>
      advanceAuditExport(tx, {
        stream: 'audit',
        expectedSeq: 0,
        afterAt: all[5]?.at ?? '',
        afterId: all[5]?.id ?? '',
        sha256: 'b'.repeat(64),
        days: {},
      }),
    );
    expect(stale).toBe(false);
    const cur1 = await run((tx) => readAuditExportCursor(tx, 'audit', 900));
    expect(cur1).toMatchObject({ seq: 1, lastSha256: SHA });
    const rest = await batch('audit', 100, 900);
    expect(rest.map((r) => r.id)).toEqual(ids.slice(1));
    expect(await advance('audit', rest)).toBe(true);
    expect(await batch('audit', 100, 900)).toEqual([]);
    expect((await run((tx) => readAuditExportCursor(tx, 'audit', 900))).oldestPendingSeconds).toBe(
      0,
    );
  });

  it('exports the staff stream with user ids in the detail pseudonymised', async () => {
    const d = nextDay();
    await q(
      `INSERT INTO staff_audit_events (staff_user_id, action, detail, trace_id, created_at)
       VALUES ($1, 'breakglass.request', $2, 'trace-1', $3)`,
      [staff, `grant for ${alice} and ${randomUUID()}`, `${d}T08:00:00Z`],
    );
    const rows = await batch('staff');
    expect(rows).toHaveLength(1);
    const line = rows[0]?.line ?? {};
    expect(line['stream']).toBe('staff');
    expect(line['staff_user_id']).toBe(staff);
    expect(String(line['detail'])).toMatch(/^grant for u_[0-9a-f]{32} and \[erased\]$/);
    expect(JSON.stringify(line)).not.toContain(alice);
  });

  it('reports a day whose table has more rows than were exported (a late commit), not fewer', async () => {
    const d = nextDay();
    await audit(alice, `${d}T12:00:00Z`);
    await audit(alice, `${d}T12:00:01Z`);
    const rows = await batch('audit');
    const mine = rows.filter((r) => r.at.startsWith(d));
    await advance('audit', mine);
    // Days are only judged once the cursor has moved past them.
    const next = nextDay();
    await audit(alice, `${next}T00:00:05Z`);
    await advance(
      'audit',
      (await batch('audit')).filter((r) => r.at.startsWith(next)),
    );
    const clean = await run((tx) => reconcileAuditExport(tx, 'audit', 30));
    expect(clean.filter((g) => g.day === d)).toEqual([]);
    // A row whose transaction began before the cursor but committed after it was skipped.
    await audit(bob, `${d}T11:00:00Z`);
    expect(
      (await run((tx) => reconcileAuditExport(tx, 'audit', 30))).find((g) => g.day === d),
    ).toEqual({
      day: d,
      dbRows: 3,
      exportedRows: 2,
    });
  });

  it('loses the pseudonym key with the account: the same id gets a different pseudonym afterwards', async () => {
    const carol = randomUUID();
    await q("INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'w_ax_c', 'c@ax.test')", [
      carol,
    ]);
    const d = nextDay();
    await audit(carol, `${d}T07:00:00Z`);
    const before = (await batch('audit')).find((r) => r.at.startsWith(d));
    const p1 = before?.line['subject'];
    expect(p1).toMatch(/^u_/);
    expect(
      Number(
        (await q('SELECT count(*) AS n FROM user_audit_salts WHERE user_id = $1', [carol]))
          .rows[0]?.['n'],
      ),
    ).toBe(1);
    await q('DELETE FROM users WHERE id = $1', [carol]);
    expect(
      Number(
        (await q('SELECT count(*) AS n FROM user_audit_salts WHERE user_id = $1', [carol]))
          .rows[0]?.['n'],
      ),
    ).toBe(0);
    // Even a new account with the same id cannot reproduce the old pseudonym.
    await q("INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'w_ax_c2', 'c2@ax.test')", [
      carol,
    ]);
    const d2 = nextDay();
    await audit(carol, `${d2}T07:00:00Z`);
    const after = (await batch('audit')).find((r) => r.at.startsWith(d2));
    expect(after?.line['subject']).toMatch(/^u_/);
    expect(after?.line['subject']).not.toBe(p1);
  });

  it('answers only scope audit_export with no user, and gives the worker no table access', async () => {
    const calls = [
      "SELECT * FROM app_audit_export_cursor('audit', 900)",
      "SELECT * FROM app_audit_export_batch('audit', 10, 900)",
      "SELECT app_audit_export_advance('audit', 0, '2026-01-01T00:00:00.000000Z', gen_random_uuid(), repeat('a', 64), '{}'::jsonb)",
      "SELECT * FROM app_audit_export_reconcile('audit', 5)",
    ];
    for (const call of calls) {
      await asRole(tdb.pool, 'autopilot_app', alice, async (c) => {
        await c.query("SELECT set_config('app.system_scope', 'audit_export', true)");
        expect(await sqlState(c, call)).toBe('42501');
      });
      await asRole(tdb.pool, 'autopilot_worker', alice, async (c) => {
        await c.query("SELECT set_config('app.system_scope', 'audit_export', true)");
        expect(await sqlState(c, call)).toBe('42501');
      });
      await asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
        await c.query("SELECT set_config('app.system_scope', 'ops_metrics', true)");
        expect(await sqlState(c, call)).toBe('42501');
      });
    }
    await asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
      await c.query("SELECT set_config('app.system_scope', 'audit_export', true)");
      expect(await sqlState(c, calls[0] ?? '')).toBeNull();
      // The gate is closed again after a call, and no table is readable or writable by the worker.
      const gate = await c.query<{ g: string | null }>(
        "SELECT current_setting('app.audit_export', true) AS g",
      );
      expect(gate.rows[0]?.g ?? '').toBe('');
      for (const stmt of [
        'SELECT salt FROM user_audit_salts',
        'SELECT * FROM audit_export_cursor',
        "UPDATE audit_export_cursor SET seq = 99 WHERE stream = 'audit'",
        "INSERT INTO audit_export_days (stream, day, row_count) VALUES ('audit', '2026-01-01', 1)",
        'DELETE FROM audit_export_days',
      ])
        expect(await sqlState(c, stmt), stmt).toBe('42501');
      // With the scope alone, the worker sees no other user's audit row.
      expect(
        Number((await c.query<{ n: string }>('SELECT count(*) AS n FROM audit_events')).rows[0]?.n),
      ).toBe(0);
    });
    await asRole(tdb.pool, 'autopilot_app', alice, async (c) => {
      expect(await sqlState(c, 'SELECT salt FROM user_audit_salts')).toBe('42501');
    });
  });

  it('refuses a bad stream, limit or lag', async () => {
    await expect(batch('audit', 0, 0)).rejects.toThrow();
    await expect(batch('audit', 1001, 0)).rejects.toThrow();
    await expect(batch('audit', 10, -1)).rejects.toThrow();
    await expect(
      run((tx) => readAuditExportBatch(tx, 'nope' as AuditExportStream, 10, 0)),
    ).rejects.toThrow();
  });
});
