/**
 * T-956 part 2 (real Postgres 16): the database half of the system moves. `defer_send` keeps the
 * state and moves `send_after` to the next UTC midnight, never earlier, and the guard trigger refuses
 * any other write to it. A person takes back a system skip only while that skip is the latest event,
 * and it comes back as their own One-tap review.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { InvalidTransitionError } from '@autopilot/core';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyTransition } from './applications.js';
import { type Database } from './client.js';
import { withSystemTx, withUserTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  type TestDatabase,
} from './__tests__/db.js';

type Step = Parameters<typeof applyTransition>[1];

function code(err: unknown): string | undefined {
  if (err instanceof InvalidTransitionError) return err.code;
  const e = err as { code?: string; cause?: { code?: string } };
  return e.code ?? e.cause?.code;
}

describe.skipIf(DATABASE_URL === undefined)('T-956 part 2: system moves in the database', () => {
  let tdb: TestDatabase;
  let db: Database;
  let wdb: Database;
  const user = randomUUID();
  const person = `user:${user}` as const;
  const trace = testTraceOrigin('b'.repeat(32));

  const asUser = (id: string, event: Step['event'], extra: Partial<Step> = {}) =>
    withUserTx(db, user, (tx) =>
      applyTransition(tx, { applicationId: id, event, actor: person, trace, ...extra }),
    );
  const asWorker = (id: string, event: Step['event'], extra: Partial<Step> = {}) =>
    withSystemTx(
      wdb,
      { scope: 'workflow_step', userId: user, reason: 'test', trace: testTraceOrigin() },
      (tx) =>
        applyTransition(tx, {
          applicationId: id,
          event,
          actor: 'worker:placer',
          trace,
          ...extra,
        }),
    );
  const row = async (id: string) =>
    (
      await tdb.pool.query<{ state: string; lane: string; send_after: Date | null }>(
        'SELECT state, lane, send_after FROM applications WHERE id = $1',
        [id],
      )
    ).rows[0];
  const topics = async (id: string) =>
    (
      await tdb.pool.query<{ topic: string }>(
        "SELECT topic FROM outbox WHERE payload->>'applicationId' = $1 ORDER BY created_at, topic",
        [id],
      )
    ).rows.map((r) => r.topic);
  /** An Auto application in auto_ready, or a drafted one. */
  const ready = async (until: 'drafted' | 'auto_ready' = 'auto_ready') => {
    const id = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO applications (user_id, state, lane, ats) VALUES ($1, 'matched', 'auto', 'greenhouse') RETURNING id",
        [user],
      )
    ).rows[0]?.id as string;
    for (const e of ['queue', 'start_draft', 'draft_ready'] as const) await asUser(id, e);
    if (until === 'auto_ready') await asUser(id, 'route_to_lane');
    return id;
  };
  const nextUtcMidnight = async () =>
    (
      await tdb.pool.query<{ t: Date }>(
        "SELECT (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC' AS t",
      )
    ).rows[0]?.t as Date;

  /** Write send_after inside a transition setting for `id` (as applyTransition does). */
  const under = async (id: string, value: string) => {
    const c = await tdb.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.state_transition', $1, true)", [id]);
      await c.query(`UPDATE applications SET send_after = ${value} WHERE id = $1`, [id]);
      await c.query('COMMIT');
      return 'ok';
    } catch (e) {
      await c.query('ROLLBACK');
      return code(e);
    } finally {
      c.release();
    }
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    wdb = await loginDatabase(tdb, 'worker');
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${user}`,
      'person@example.test',
    ]);
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('defer_send keeps the state, waits until the next UTC midnight and sends nothing before then', async () => {
    for (const s of ['auto_ready', 'drafted'] as const) {
      const id = await ready(s);
      const before = await topics(id);
      const res = await asWorker(id, 'defer_send', { reason: 'daily_limit' });
      expect(res.from).toBe(s);
      expect(res.to).toBe(s);
      expect(res.effects).toEqual([]);
      const r = await row(id);
      expect(r?.state).toBe(s);
      expect(r?.lane).toBe('auto');
      expect(r?.send_after?.toISOString()).toBe((await nextUtcMidnight()).toISOString());
      // T-956 AC 3 (later day): a waiting Auto send gets one submit that can not be claimed before
      // its day; a drafted one is routed again by the draft step, so nothing is queued for it.
      const queued = await tdb.pool.query<{
        topic: string;
        status: string;
        at_day: boolean;
        lane: string;
        user_id: string;
      }>(
        `SELECT o.topic, o.status, o.available_at = a.send_after AS at_day, o.payload->>'lane' AS lane, o.user_id
           FROM outbox o JOIN applications a ON a.id = (o.payload->>'applicationId')::uuid
          WHERE a.id = $1 AND o.available_at > now()`,
        [id],
      );
      expect(queued.rows).toEqual(
        s === 'auto_ready'
          ? [
              {
                topic: 'workflow.submit',
                status: 'pending',
                at_day: true,
                lane: 'auto',
                user_id: user,
              },
            ]
          : [],
      );
      expect(await topics(id)).toEqual(
        s === 'auto_ready' ? [...before, 'workflow.submit'] : before,
      );
      const ev = await tdb.pool.query<{ from_state: string; to_state: string; reason: string }>(
        "SELECT from_state, to_state, reason FROM application_events WHERE application_id = $1 AND event = 'defer_send'",
        [id],
      );
      expect(ev.rows).toEqual([{ from_state: s, to_state: s, reason: 'daily_limit' }]);
    }
  });

  it('a second deferral never moves send_after earlier', async () => {
    const id = await ready();
    const later = new Date(Date.now() + 5 * 86_400_000);
    // Only a transition of this row may move it: set a later wait inside one.
    expect(await under(id, `'${later.toISOString()}'::timestamptz`)).toBe('ok');
    await asWorker(id, 'defer_send', { reason: 'daily_limit' });
    expect((await row(id))?.send_after?.toISOString()).toBe(later.toISOString());
  });

  it('send_after changes only inside a transition of that row, and never earlier or to null', async () => {
    const id = await ready();
    await asWorker(id, 'defer_send', { reason: 'daily_limit' });
    // Outside the state machine: refused, for the app login and the worker login alike.
    const direct = sql`UPDATE applications SET send_after = now() + interval '9 days' WHERE id = ${id}`;
    const viaApp = await withUserTx(db, user, (tx) => tx.execute(direct)).catch((e: unknown) => e);
    expect(code(viaApp)).toBe('42501');
    const viaWorker = await withSystemTx(
      wdb,
      { scope: 'workflow_step', userId: user, reason: 'test', trace: testTraceOrigin() },
      (tx) => tx.execute(direct),
    ).catch((e: unknown) => e);
    expect(code(viaWorker)).toBe('42501');
    expect(await under(id, "now() - interval '1 day'")).toBe('23514');
    expect(await under(id, 'NULL')).toBe('23514');
    // Another row's transition setting does not open this row.
    const other = await ready();
    const c = await tdb.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.state_transition', $1, true)", [other]);
      const err = await c
        .query("UPDATE applications SET send_after = now() + interval '9 days' WHERE id = $1", [id])
        .catch((e: unknown) => e);
      expect(code(err)).toBe('42501');
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
    const insert = await tdb.pool
      .query(
        "INSERT INTO applications (user_id, state, lane, ats, send_after) VALUES ($1, 'matched', 'auto', 'greenhouse', now())",
        [user],
      )
      .catch((e: unknown) => e);
    expect(code(insert)).toBe('42501');
  });

  it('the person takes back a system skip into their own One-tap review', async () => {
    const id = await ready();
    await asWorker(id, 'skip', { reason: 'weak_match' });
    expect((await row(id))?.state).toBe('skipped');
    const res = await asUser(id, 'undo_system_skip');
    expect(res.to).toBe('awaiting_review');
    const r = await row(id);
    expect(r?.state).toBe('awaiting_review');
    expect(r?.lane).toBe('one_tap');
    expect(await topics(id)).toContain('workflow.prepare_answers');
  });

  it('only while the system skip is the latest event, and never for a closed job or a user skip', async () => {
    const once = await ready();
    await asWorker(once, 'skip', { reason: 'scam_flag' });
    await asUser(once, 'undo_system_skip');
    await asUser(once, 'skip', { reason: 'skip_other' });
    // The latest skip is now the person's own: nothing to take back.
    expect(code(await asUser(once, 'undo_system_skip').catch((e: unknown) => e))).toBe(
      'undo_not_allowed',
    );

    const closed = await ready();
    await asWorker(closed, 'skip', { reason: 'job_closed' });
    expect(code(await asUser(closed, 'undo_system_skip').catch((e: unknown) => e))).toBe(
      'undo_not_allowed',
    );

    const byWorker = await ready();
    await asWorker(byWorker, 'skip', { reason: 'weak_match' });
    expect(code(await asWorker(byWorker, 'undo_system_skip').catch((e: unknown) => e))).toBe(
      'undo_not_allowed',
    );
    expect((await row(byWorker))?.state).toBe('skipped');
  });

  it('the person may not make a system skip or a deferral', async () => {
    const id = await ready();
    expect(code(await asUser(id, 'skip', { reason: 'weak_match' }).catch((e: unknown) => e))).toBe(
      'actor_not_allowed',
    );
    expect(
      code(await asUser(id, 'defer_send', { reason: 'daily_limit' }).catch((e: unknown) => e)),
    ).toBe('actor_not_allowed');
    expect((await row(id))?.state).toBe('auto_ready');
  });
});
