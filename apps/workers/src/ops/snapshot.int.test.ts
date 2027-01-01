/**
 * T-718 D5: `ops.metrics_snapshot` sets the database gauges from one aggregate read. Real
 * Postgres; the EMF lines are read back. Every topic is reported (0 when drained), attribute
 * values are catalog tokens, and nothing carries a user id.
 */
import { randomUUID } from 'node:crypto';
import { OUTBOX_TOPICS } from '@autopilot/contracts';
import type { DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  setSendRouteAgeForTest,
  type TestDatabase,
} from '@autopilot/db/testing';
import { EmfMetricExporter, initMetrics, type MetricsHandle } from '@autopilot/observability';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it as vitestIt,
} from 'vitest';
import { runOpsSnapshot, setOpsGauges } from './snapshot.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
type Doc = Record<string, unknown>;

describe.skipIf(DATABASE_URL === undefined)('T-718 ops snapshot job', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let docs: Doc[];
  let meters: MetricsHandle;
  const user = randomUUID();
  const named = (metric: string) => docs.filter((d) => metric in d);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 2 });
    await tdb.pool.query(
      "INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'w_s', 's@x.test')",
      [user],
    );
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  beforeEach(() => {
    docs = [];
    meters = initMetrics({
      mode: 'emf',
      service: 'workers',
      intervalMs: 3_600_000,
      exporter: new EmfMetricExporter({ write: (l) => docs.push(JSON.parse(l) as Doc) }),
    });
  });
  afterEach(async () => {
    await meters.shutdown();
  });

  it('sets lag, pending by topic, dead, job ages, board ratio and backlog', async () => {
    await tdb.pool.query(
      `INSERT INTO outbox (user_id, topic, payload, idempotency_key, status, available_at)
       VALUES ($1, 'workflow.ghost_timer', '{}', $2, 'pending', now() - interval '90 seconds')`,
      [user, `t:${randomUUID()}`],
    );
    await tdb.pool.query(
      "INSERT INTO job_runs (name, due_at, last_ok_at) VALUES ('match.fanout', now(), now() - interval '30 seconds')",
    );
    await runOpsSnapshot({ data });
    await meters.forceFlush();

    expect(
      named('outbox.oldest_pending_seconds')[0]?.['outbox.oldest_pending_seconds'],
    ).toBeGreaterThanOrEqual(89);
    const pending = Object.fromEntries(
      named('outbox.pending').map((d) => [String(d['topic']), d['outbox.pending']]),
    );
    expect(Object.keys(pending).sort()).toEqual([...OUTBOX_TOPICS].sort());
    expect(pending['workflow.ghost_timer']).toBe(1);
    expect(pending['workflow.match_profile']).toBe(0);
    expect(named('outbox.dead')[0]?.['outbox.dead']).toBe(0);
    const ages = named('scheduler.last_ok_age_seconds');
    expect(ages.map((d) => d['job'])).toEqual(['match.fanout']);
    expect(named('discovery.boards_fresh_ratio')[0]?.['discovery.boards_fresh_ratio']).toBe(1);
    expect(named('review.backlog_oldest_seconds')[0]?.['review.backlog_oldest_seconds']).toBe(0);
    // T-824 AC 4: every processing step reports, also while nothing waits.
    const waiting = named('processing.oldest_waiting_seconds');
    expect(waiting.map((d) => d['stage']).sort()).toEqual(['embed', 'model', 'roles', 'rules']);
    // T-959 part 3: no route is open here, so none is held.
    expect(named('send_route.held_hours')[0]?.['send_route.held_hours']).toBe(0);
    expect(JSON.stringify(docs)).not.toContain(user);
  });

  it('T-959 part 3: reports how long an open send route has been held', async () => {
    const route = { ats: 'lever', route: 'runner' } as const;
    await setSendRouteAgeForTest(tdb.pool, { ...route, audience: 'owner', changedHoursAgo: 75 });
    await runOpsSnapshot({ data });
    await meters.forceFlush();
    expect(named('send_route.held_hours')[0]?.['send_route.held_hours']).toBeCloseTo(27, 0);
    await setSendRouteAgeForTest(tdb.pool, { ...route, audience: 'nobody', changedHoursAgo: 0 });
  });

  it('drops job names outside the catalog and computes the board ratio', async () => {
    setOpsGauges({
      oldestPendingSeconds: 0,
      dead: 0,
      pendingByTopic: {},
      lastOkAgeByJob: { 'match.fanout': 5, 'old.removed_job': 9 },
      boardsActive: 4,
      boardsFresh: 3,
      backlogOldestSeconds: 0,
    });
    await meters.forceFlush();
    expect(named('scheduler.last_ok_age_seconds').map((d) => d['job'])).toEqual(['match.fanout']);
    expect(named('discovery.boards_fresh_ratio')[0]?.['discovery.boards_fresh_ratio']).toBe(0.75);
  });
});
