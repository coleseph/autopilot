/**
 * T-754 part 3 (docs/design/T-754.md section 6; W2's build condition 5): the four user-owned tables
 * of "we fill, the person sends" in a real Postgres with deployed-shaped logins. A two-user probe
 * for each table, one open session per application, and the monitor's counts.
 */
import { randomUUID } from 'node:crypto';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from './client.js';
import {
  endStepFillSession,
  fillCheckSeen,
  fillHealth,
  fillNoticeSeen,
  loadStepFillSession,
  markFillNoticeSeen,
  markTrustedPress,
  openStepFillSession,
  recordFillCheck,
  recordStepFill,
  stepFillCount,
  touchStepFillPress,
} from './step-fill.js';
import { withSystemTx, withUserTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  type TestDatabase,
} from './__tests__/db.js';

const TABLES = ['step_fill_sessions', 'step_fills', 'step_fill_checks', 'fill_notices_seen'];
const COUNTS = { filled: 4, hadValue: 1, yours: 2, neverFilled: 1 };

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string }; message?: string };
    return e.cause?.code ?? e.code ?? e.message ?? 'error';
  }
}

describe.skipIf(DATABASE_URL === undefined)('T-754 step-fill records (database)', () => {
  let tdb: TestDatabase;
  let app: Database;
  let worker: Database;
  let ops: Database;
  const ann = randomUUID();
  const ben = randomUUID();
  const apps: Record<string, string> = {};
  const sessions: Record<string, string> = {};

  const as = <T>(userId: string, fn: Parameters<typeof withUserTx<T>>[2]) =>
    withUserTx(app, userId, fn);
  const open = (userId: string, applicationId: string, system = 'workable' as const) =>
    as(userId, (tx) =>
      openStepFillSession(tx, {
        userId,
        applicationId,
        system,
        tenant: 'exampleco',
        jobRef: 'ABC123',
        traceId: 'trace-t',
      }),
    );
  const health = () =>
    withSystemTx(
      worker,
      { scope: 'send_health', reason: 'read fill health', trace: testTraceOrigin() },
      (tx) => fillHealth(tx, 'workable'),
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    app = await loginDatabase(tdb, 'app');
    worker = await loginDatabase(tdb, 'worker');
    ops = await loginDatabase(tdb, 'ops');
    await tdb.pool.query(
      `INSERT INTO users (id, workos_user_id, email)
       VALUES ($1, 'wos_ann', 'ann@example.test'), ($2, 'wos_ben', 'ben@example.test')`,
      [ann, ben],
    );
    for (const [name, userId] of [
      ['ann', ann],
      ['ann2', ann],
      ['ben', ben],
    ] as const) {
      const r = await tdb.pool.query<{ id: string }>(
        "INSERT INTO applications (user_id, state, lane, ats) VALUES ($1, 'matched', 'manual', 'workable') RETURNING id",
        [userId],
      );
      apps[name] = r.rows[0]?.id ?? '';
    }
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('every table has forced row-level security and one policy bound to the signed-in person', async () => {
    const rls = await tdb.pool.query<{ relname: string; on: boolean; forced: boolean }>(
      'SELECT relname, relrowsecurity AS on, relforcerowsecurity AS forced FROM pg_class WHERE relname = ANY($1)',
      [TABLES],
    );
    expect(rls.rows.length).toBe(4);
    expect(rls.rows.every((r) => r.on && r.forced)).toBe(true);
    const policies = await tdb.pool.query<{ tablename: string; qual: string; with_check: string }>(
      'SELECT tablename, qual, with_check FROM pg_policies WHERE tablename = ANY($1)',
      [TABLES],
    );
    const own = policies.rows.filter((p) => !p.qual.includes('app.send_health'));
    expect(own.length).toBe(4);
    // Two more, for the monitor's counts: SELECT only, open only inside app_fill_health.
    expect(policies.rows.length).toBe(6);
    for (const p of own) {
      expect(p.qual).toContain('app_current_user_id()');
      expect(p.with_check).toContain('app_current_user_id()');
    }
  });

  it('with no person set, the app login reads and writes nothing (default deny)', async () => {
    for (const t of TABLES) {
      const rows = await app.execute(sql.raw(`SELECT * FROM ${t}`));
      expect(rows.rows).toEqual([]);
    }
    expect(
      await code(
        app.execute(
          sql`INSERT INTO fill_notices_seen (user_id, system, notice_version) VALUES (${ann}::uuid, 'workable', 'fill-notice-v1')`,
        ),
      ),
    ).toBe('42501');
  });

  it('one open session per application: a second open ends the first as superseded', async () => {
    const first = await open(ann, apps['ann'] ?? '');
    const second = await open(ann, apps['ann'] ?? '');
    expect(second).not.toBe(first);
    const old = await as(ann, (tx) => loadStepFillSession(tx, first));
    expect(old?.endedReason).toBe('superseded');
    const now = await as(ann, (tx) => loadStepFillSession(tx, second));
    expect(now).toMatchObject({ system: 'workable', tenant: 'exampleco', endedAt: null });
    sessions['ann'] = second;
    // The database itself refuses two open sessions, whatever the code does.
    expect(
      await code(
        as(ann, (tx) =>
          tx.execute(
            sql`INSERT INTO step_fill_sessions (user_id, application_id, system, tenant, job_ref, trace_id)
                VALUES (${ann}::uuid, ${apps['ann']}::uuid, 'workable', 'exampleco', 'ABC123', 't')`,
          ),
        ),
      ),
    ).toBe('23505');
  });

  it('a press is counted by the server, and our fill clears an earlier trusted press', async () => {
    const id = sessions['ann'] ?? '';
    await as(ann, (tx) => markTrustedPress(tx, id));
    await as(ann, (tx) => touchStepFillPress(tx, id));
    const s = await as(ann, (tx) => loadStepFillSession(tx, id));
    expect(s?.lastPressAt).not.toBeNull();
    expect(s?.trustedPressAt).toBeNull();
    const record = () =>
      as(ann, (tx) =>
        recordStepFill(tx, {
          userId: ann,
          sessionId: id,
          counts: COUNTS,
          s3Keys: [],
          traceId: 'trace-t',
        }),
      );
    expect(await record()).toBe(1);
    expect(await record()).toBe(2);
    expect(await as(ann, (tx) => stepFillCount(tx, id))).toBe(2);
    // No column can hold a label or a value: the row is ids, counts and keys.
    const cols = await tdb.pool.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'step_fills' ORDER BY 1",
    );
    expect(cols.rows.map((c) => c.column_name)).toEqual([
      'created_at',
      'filled',
      'had_value',
      'id',
      'never_filled',
      's3_keys',
      'session_id',
      'step_no',
      'trace_id',
      'user_id',
      'yours',
    ]);
  });

  it('W2 condition 5: another person sees none of it and can change none of it', async () => {
    const annSession = sessions['ann'] ?? '';
    await as(ann, (tx) => markFillNoticeSeen(tx, ann, 'workable'));
    await as(ann, (tx) => recordFillCheck(tx, ann, apps['ann2'] ?? '', 'check'));
    // Reads: Ben gets nothing of Ann's from any of the four tables.
    for (const t of TABLES) {
      const rows = await as(ben, (tx) => tx.execute(sql.raw(`SELECT * FROM ${t}`)));
      expect(rows.rows, t).toEqual([]);
    }
    expect(await as(ben, (tx) => loadStepFillSession(tx, annSession))).toBeNull();
    expect(await as(ben, (tx) => stepFillCount(tx, annSession))).toBe(0);
    expect(await as(ben, (tx) => fillCheckSeen(tx, apps['ann2'] ?? ''))).toBe(false);
    expect(await as(ben, (tx) => fillNoticeSeen(tx, ann, 'workable'))).toBe(false);
    // Writes: Ben cannot end Ann's session, press in it, or write a row in her name.
    expect(await as(ben, (tx) => endStepFillSession(tx, annSession, 'stopped'))).toBe(false);
    await as(ben, (tx) => touchStepFillPress(tx, annSession));
    expect(
      await code(
        as(ben, (tx) =>
          recordStepFill(tx, {
            userId: ann,
            sessionId: annSession,
            counts: COUNTS,
            s3Keys: [],
            traceId: 'trace-t',
          }),
        ),
      ),
    ).toBe('42501');
    expect(await code(as(ben, (tx) => recordFillCheck(tx, ann, apps['ann'] ?? '', 'check')))).toBe(
      '42501',
    );
    expect(await code(as(ben, (tx) => markFillNoticeSeen(tx, ann, 'icims')))).toBe('42501');
    expect(
      await code(
        as(ben, (tx) =>
          openStepFillSession(tx, {
            userId: ann,
            applicationId: apps['ann'] ?? '',
            system: 'workable',
            tenant: 'exampleco',
            jobRef: 'ABC123',
            traceId: 'trace-t',
          }),
        ),
      ),
    ).toBe('42501');
    // Ann's rows are as she left them.
    const still = await as(ann, (tx) => loadStepFillSession(tx, annSession));
    expect(still?.endedAt).toBeNull();
    expect(await as(ann, (tx) => stepFillCount(tx, annSession))).toBe(2);
    expect(await as(ann, (tx) => fillCheckSeen(tx, apps['ann2'] ?? ''))).toBe(true);
    expect(await as(ann, (tx) => fillNoticeSeen(tx, ann, 'workable'))).toBe(true);
    expect(await as(ann, (tx) => fillNoticeSeen(tx, ann, 'icims'))).toBe(false);
  });

  it('a check is kept per application and the first one stays', async () => {
    const appId = apps['ann2'] ?? '';
    expect(await as(ann, (tx) => recordFillCheck(tx, ann, appId, 'blocked'))).toBe(false);
    const kind = await tdb.pool.query<{ kind: string }>(
      'SELECT kind FROM step_fill_checks WHERE application_id = $1',
      [appId],
    );
    expect(kind.rows).toEqual([{ kind: 'check' }]);
    expect(await as(ann, (tx) => fillCheckSeen(tx, apps['ann'] ?? ''))).toBe(false);
  });

  it('the tables refuse an unknown system, end reason, notice version or a count out of range', async () => {
    const bad = (q: ReturnType<typeof sql>) => code(as(ann, (tx) => tx.execute(q)));
    expect(
      await bad(
        sql`INSERT INTO fill_notices_seen (user_id, system, notice_version) VALUES (${ann}::uuid, 'greenhouse', 'fill-notice-v1')`,
      ),
    ).toBe('23514');
    expect(
      await bad(
        sql`INSERT INTO fill_notices_seen (user_id, system, notice_version) VALUES (${ann}::uuid, 'workable', 'This site may save')`,
      ),
    ).toBe('23514');
    expect(
      await bad(
        sql`UPDATE step_fill_sessions SET ended_at = now(), ended_reason = 'sent by us' WHERE id = ${sessions['ann']}::uuid`,
      ),
    ).toBe('23514');
    expect(
      await bad(
        sql`UPDATE step_fill_sessions SET tenant = 'Acme Corp <script>' WHERE id = ${sessions['ann']}::uuid`,
      ),
    ).toBe('23514');
    expect(
      await bad(
        sql`INSERT INTO step_fills (user_id, session_id, step_no, filled, had_value, yours, never_filled, trace_id)
            VALUES (${ann}::uuid, ${sessions['ann']}::uuid, 9, 5000, 0, 0, 0, 't')`,
      ),
    ).toBe('23514');
  });

  it('the monitor gets counts only, of sessions with a fill, and only the worker and ops may ask', async () => {
    expect(await health()).toEqual({
      audience: 'nobody',
      blocked: false,
      tagged: false,
      checksSinceOpen: 0,
      daySessions: 1,
      dayCheckSessions: 0,
      dayCheckPeople: 0,
      weekSessions: 1,
      weekCheckSessions: 0,
    });
    // Ann's session ends at a visible check; Ben's had no fill, so its check does not count.
    expect(await as(ann, (tx) => endStepFillSession(tx, sessions['ann'] ?? '', 'check'))).toBe(
      true,
    );
    const bens = await open(ben, apps['ben'] ?? '');
    await as(ben, (tx) => endStepFillSession(tx, bens, 'check'));
    expect(await health()).toMatchObject({
      checksSinceOpen: 1,
      daySessions: 1,
      dayCheckSessions: 1,
      dayCheckPeople: 1,
    });
    // A block page counts with or without a fill.
    const blocked = await open(ben, apps['ben'] ?? '');
    await as(ben, (tx) => endStepFillSession(tx, blocked, 'blocked'));
    expect((await health())?.blocked).toBe(true);
    expect(await code(app.execute(sql`SELECT * FROM app_fill_health('workable')`))).toBe('42501');
    expect(await code(ops.execute(sql`SELECT * FROM app_fill_health('greenhouse')`))).not.toBe(
      'ok',
    );
    // The worker has no way to read a person's rows without being that person.
    const rows = await worker.execute(sql`SELECT * FROM step_fill_sessions`);
    expect(rows.rows).toEqual([]);
  });

  it('deleting the application or the person removes the rows', async () => {
    await tdb.pool.query('DELETE FROM applications WHERE id = $1', [apps['ann']]);
    const left = await tdb.pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM step_fills f JOIN step_fill_sessions s ON s.id = f.session_id WHERE s.user_id = $1',
      [ann],
    );
    expect(left.rows[0]?.n).toBe(0);
    await tdb.pool.query('DELETE FROM users WHERE id = $1', [ann]);
    for (const t of TABLES) {
      const n = await tdb.pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${t} WHERE user_id = $1`,
        [ann],
      );
      expect(n.rows[0]?.n, t).toBe(0);
    }
  });
});
