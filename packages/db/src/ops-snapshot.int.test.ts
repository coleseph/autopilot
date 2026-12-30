/**
 * T-718 D5 on real Postgres: app_ops_snapshot returns aggregates only (lag, counts by topic, job
 * ages, board freshness, drafting backlog), answers only the `ops_metrics` scope with no user, and
 * its gate opens no row outside the call.
 */
import { randomUUID } from 'node:crypto';
import { OUTBOX_TOPICS } from '@autopilot/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import { readOpsSnapshot } from './ops-snapshot.js';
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
describe.skipIf(DATABASE_URL === undefined)('ops snapshot (T-718 D5)', () => {
  let tdb: TestDatabase;
  let db: Database;
  const user = randomUUID();
  const q = (text: string, values: unknown[] = []) =>
    tdb.pool.query<Record<string, string | number | null>>(text, values);
  const snapshot = (catalog?: { topics: string[]; jobs: string[] }) =>
    withSystemTx(db, { scope: 'ops_metrics', reason: 'test', trace: testTraceOrigin() }, (tx) =>
      readOpsSnapshot(tx, catalog),
    );
  const CALL_SQL =
    "SELECT * FROM app_ops_snapshot(ARRAY['workflow.ghost_timer'], ARRAY['match.fanout'])";
  const zeros = Object.fromEntries(OUTBOX_TOPICS.map((t) => [t, 0]));
  const outbox = (topic: string, status: string, availableAt: string) =>
    q(
      `INSERT INTO outbox (user_id, topic, payload, idempotency_key, status, available_at)
       VALUES ($1, $2, '{}', $3, $4, ${availableAt})`,
      [user, topic, `t:${randomUUID()}`, status],
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'worker');
    await q("INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'w_ops', 'ops@x.test')", [
      user,
    ]);
  });
  afterAll(async () => {
    await tdb.drop();
  });
  // application_events is append-only, so applications are not cleared: only the backlog test adds any.
  beforeEach(async () => {
    await q('DELETE FROM outbox');
    await q('DELETE FROM job_runs');
    await q('DELETE FROM company_boards');
  });

  it('is all zeros and empty maps on an empty database', async () => {
    expect(await snapshot()).toEqual({
      oldestPendingSeconds: 0,
      dead: 0,
      pendingByTopic: zeros,
      lastOkAgeByJob: {},
      boardsActive: 0,
      boardsFresh: 0,
      backlogOldestSeconds: 0,
    });
  });

  it('measures outbox lag on due rows only, and counts pending by topic and dead', async () => {
    await outbox('workflow.ghost_timer', 'pending', "now() - interval '120 seconds'");
    await outbox('workflow.ghost_timer', 'pending', "now() - interval '10 seconds'");
    // Backing off to a later time: pending, but not lag.
    await outbox('workflow.match_profile', 'pending', "now() + interval '1 hour'");
    await outbox('workflow.match_profile', 'dead', "now() - interval '1 day'");
    await outbox('workflow.match_profile', 'delivered', "now() - interval '1 day'");
    const s = await snapshot();
    expect(s.oldestPendingSeconds).toBeGreaterThanOrEqual(119);
    expect(s.oldestPendingSeconds).toBeLessThan(200);
    expect(s.pendingByTopic).toEqual({
      ...zeros,
      'workflow.ghost_timer': 2,
      'workflow.match_profile': 1,
    });
    expect(s.dead).toBe(1);
  });

  it('gives each job its age since the last good run, or since creation when never run', async () => {
    await q(
      `INSERT INTO job_runs (name, due_at, last_ok_at, created_at) VALUES
         ('match.fanout', now(), now() - interval '600 seconds', now() - interval '1 day'),
         ('discovery.registry_health', now(), NULL, now() - interval '300 seconds')`,
    );
    const ages = (await snapshot()).lastOkAgeByJob;
    expect(Object.keys(ages).sort()).toEqual(['discovery.registry_health', 'match.fanout']);
    expect(ages['match.fanout']).toBeGreaterThanOrEqual(599);
    expect(ages['match.fanout']).toBeLessThan(700);
    expect(ages['discovery.registry_health']).toBeGreaterThanOrEqual(299);
  });

  it('keys its maps by the catalog passed in, never by values read from rows (condition 2)', async () => {
    await outbox('workflow.ghost_timer', 'pending', 'now()');
    await outbox('workflow.match_profile', 'pending', 'now()');
    await q(
      `INSERT INTO job_runs (name, due_at, last_ok_at) VALUES
         ('match.fanout', now(), now()), ('old.removed_job', now(), now())`,
    );
    const s = await snapshot({ topics: ['workflow.ghost_timer'], jobs: ['match.fanout'] });
    expect(s.pendingByTopic).toEqual({ 'workflow.ghost_timer': 1 });
    expect(Object.keys(s.lastOkAgeByJob)).toEqual(['match.fanout']);
    // Not a catalog token: refused before any row is read.
    for (const bad of [['x'], ['Workflow.ghost'], ["a.b'; --"]])
      await expect(snapshot({ topics: bad, jobs: [] }), bad[0]).rejects.toMatchObject({
        cause: { code: '23514' },
      });
  });

  it('counts fresh boards: active, no failure, checked within twice their cadence', async () => {
    const board = (slug: string, cols: string) =>
      q(
        `INSERT INTO company_boards (ats, slug, refresh_interval_s, failure_count, last_checked_at, retired_at)
         VALUES ('greenhouse', $1, ${cols})`,
        [slug],
      );
    await board('fresh', "3600, 0, now() - interval '1 hour', NULL");
    await board('stale', "3600, 0, now() - interval '3 hours', NULL");
    await board('failing', "3600, 2, now() - interval '5 minutes', NULL");
    await board('never', '3600, 0, NULL, NULL');
    await board('retired', '3600, 0, now(), now()');
    const s = await snapshot();
    expect(s.boardsActive).toBe(4);
    expect(s.boardsFresh).toBe(1);
  });

  it('ages the drafting backlog from queued and drafting only', async () => {
    // Applications start in discovered, matched or queued; drafting is reached by a transition.
    const app = async (initial: string, changed: string, next?: string) => {
      const id = (
        await q(
          `INSERT INTO applications (user_id, state, lane, ats) VALUES ($1, $2, 'one_tap', 'greenhouse')
           RETURNING id`,
          [user, initial],
        )
      ).rows[0]?.id as string;
      if (next !== undefined) {
        // Fixture only: the state machine's transition marker, as applications.ts sets it.
        const c = await tdb.pool.connect();
        try {
          await c.query('BEGIN');
          await c.query("SELECT set_config('app.state_transition', $1, true)", [id]);
          await c.query(
            `INSERT INTO application_events (user_id, application_id, from_state, to_state, event, actor)
             VALUES ($1, $2, $3, $4, 'start_drafting', 'system')`,
            [user, id, initial, next],
          );
          await c.query('UPDATE applications SET state = $2 WHERE id = $1', [id, next]);
          await c.query('COMMIT');
        } finally {
          c.release();
        }
      }
      await q(`UPDATE applications SET state_changed_at = ${changed} WHERE id = $1`, [id]);
    };
    await app('queued', "now() - interval '900 seconds'");
    await app('queued', "now() - interval '60 seconds'", 'drafting');
    await app('matched', "now() - interval '1 day'");
    const s = await snapshot();
    expect(s.backlogOldestSeconds).toBeGreaterThanOrEqual(899);
    expect(s.backlogOldestSeconds).toBeLessThan(1000);
    await q("UPDATE applications SET state_changed_at = now() WHERE state = 'queued'");
    const after = await snapshot();
    expect(after.backlogOldestSeconds).toBeGreaterThanOrEqual(59);
    expect(after.backlogOldestSeconds).toBeLessThan(100);
  });

  it('answers only scope ops_metrics with no user, and returns numbers and tokens only', async () => {
    await outbox('workflow.ghost_timer', 'pending', 'now()');
    await asRole(tdb.pool, 'autopilot_app', user, async (c) => {
      expect(await sqlState(c, CALL_SQL)).toBe('42501');
    });
    await asRole(tdb.pool, 'autopilot_worker', user, async (c) => {
      await c.query("SELECT set_config('app.system_scope', 'ops_metrics', true)");
      expect(await sqlState(c, CALL_SQL)).toBe('42501');
    });
    await asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
      await c.query("SELECT set_config('app.system_scope', 'match_fanout', true)");
      expect(await sqlState(c, CALL_SQL)).toBe('42501');
    });
    await asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
      await c.query("SELECT set_config('app.system_scope', 'ops_metrics', true)");
      const res = await c.query(CALL_SQL);
      expect(res.fields.map((f) => f.name)).toEqual([
        'oldest_pending_seconds',
        'dead',
        'pending_by_topic',
        'last_ok_age_by_job',
        'boards_active',
        'boards_fresh',
        'backlog_oldest_seconds',
      ]);
      expect(JSON.stringify(res.rows)).not.toContain(user);
      // The gate is closed again after the call: the scope alone opens no outbox row.
      const gate = await c.query<{ g: string | null }>(
        "SELECT current_setting('app.ops_metrics', true) AS g",
      );
      expect(gate.rows[0]?.g ?? '').toBe('');
      expect(
        (await c.query<{ n: number }>('SELECT count(*)::int AS n FROM outbox')).rows[0]?.n,
      ).toBe(0);
    });
  });
});
