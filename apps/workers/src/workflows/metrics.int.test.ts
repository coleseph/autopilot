/**
 * T-718 section 3.2: the worker instruments. Outbox deliveries are counted by topic and outcome
 * (ok, failed, dead) and timed; scheduled runs by job and outcome; workflow bodies by name and
 * outcome. Real Postgres; the EMF lines the exporter writes are read back. No attribute carries a
 * row id, a user id or a payload value.
 */
import { randomUUID } from 'node:crypto';
import { SCHEDULED_JOB_NAMES, SCHEDULED_JOBS } from '@autopilot/contracts';
import { OUTBOX_MAX_ATTEMPTS, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import {
  createLogger,
  EmfMetricExporter,
  initMetrics,
  type MetricsHandle,
} from '@autopilot/observability';
import { captureLogs } from '@autopilot/observability/testing';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it as vitestIt,
} from 'vitest';
import { countedRun } from './define.js';
import { drainOutboxOnce, type OutboxHandlers } from './dispatcher.js';
import { createScheduler, type SchedulerLog } from './scheduled.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
type Doc = Record<string, unknown>;
const JOB = 'privacy.retention_purge' as const;
const TOPIC = 'workflow.ghost_timer' as const;
const sleep = (ms: number) =>
  new Promise<void>((r) => {
    setTimeout(r, ms);
  });

describe.skipIf(DATABASE_URL === undefined)('T-718 worker metrics', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let docs: Doc[];
  let meters: MetricsHandle;
  const user = randomUUID();
  const log = createLogger({
    service: 'workers',
    env: 'test',
    version: 'x',
    destination: captureLogs().stream,
  });
  const quiet: SchedulerLog = {
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
  };
  const enqueue = async (attempts = 0) => {
    const payload = { applicationId: randomUUID(), userId: user, days: 7 };
    await tdb.pool.query(
      "INSERT INTO outbox (user_id, topic, payload, idempotency_key, status, available_at, attempts) VALUES ($1, $2, $3, $4, 'pending', now(), $5)",
      [user, TOPIC, JSON.stringify(payload), `test:${randomUUID()}`, attempts],
    );
  };
  const named = (metric: string) => docs.filter((d) => metric in d);
  const values = (metric: string, key: string) =>
    Object.fromEntries(named(metric).map((d) => [String(d[key]), d[metric]]));

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    await tdb.pool.query(
      "INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'w_m', 'm@x.test')",
      [user],
    );
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    await tdb.pool.query('DELETE FROM outbox');
    await tdb.pool.query('DELETE FROM job_runs');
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

  it('counts outbox deliveries by topic and outcome, and times each handler', async () => {
    await enqueue();
    await enqueue();
    let calls = 0;
    const handlers: OutboxHandlers = {
      [TOPIC]: () => {
        calls += 1;
        return calls === 1 ? Promise.resolve() : Promise.reject(new TypeError('boom'));
      },
    };
    expect(await drainOutboxOnce(data, handlers, 50, log)).toEqual({ delivered: 1, failed: 1 });
    await enqueue(OUTBOX_MAX_ATTEMPTS - 1);
    await drainOutboxOnce(data, handlers, 50, log);
    await meters.forceFlush();

    expect(values('outbox.deliveries', 'outcome')).toEqual({ ok: 1, failed: 1, dead: 1 });
    for (const d of named('outbox.deliveries')) {
      expect(d['topic']).toBe(TOPIC);
      expect(Object.keys(d).sort()).toEqual(['_aws', 'outbox.deliveries', 'outcome', 'topic']);
    }
    expect(named('outbox.delivery.duration')).toHaveLength(1);
    expect(JSON.stringify(docs)).not.toContain(user);
  });

  it('counts scheduled runs by job and outcome, and times each', async () => {
    let calls = 0;
    const scheduler = createScheduler({
      data,
      jobs: {
        [JOB]: {
          run: () => {
            calls += 1;
            return calls === 1 ? Promise.reject(new TypeError('boom')) : Promise.resolve();
          },
        },
      },
      owner: 'privacy:m:1:mmmm',
      log: quiet,
      role: 'privacy',
      disabled: SCHEDULED_JOB_NAMES.filter(
        (n) => SCHEDULED_JOBS[n].role === 'privacy' && n !== JOB,
      ),
      tickMs: 50,
      random: () => 0,
      cadence: { [JOB]: { everyMs: 60_000, timeoutMs: 5000 } },
    });
    const stop = new AbortController();
    const loop = scheduler.run(stop.signal);
    await sleep(300);
    await tdb.pool.query('UPDATE job_runs SET due_at = now() WHERE name = $1', [JOB]);
    await sleep(300);
    stop.abort();
    await loop;
    await meters.forceFlush();

    const runs = named('scheduler.runs').filter((d) => d['job'] === JOB);
    expect(Object.fromEntries(runs.map((d) => [d['outcome'], d['scheduler.runs']]))).toEqual({
      ok: 1,
      failed: 1,
    });
    const timed = named('scheduler.run.duration').filter((d) => d['job'] === JOB);
    expect(timed).toHaveLength(1);
  });

  it('counts workflow bodies by name and outcome; a failure still throws', async () => {
    await countedRun('test.metrics', () => Promise.resolve(1));
    await expect(
      countedRun('test.metrics', () => Promise.reject(new Error('down'))),
    ).rejects.toThrow('down');
    await meters.forceFlush();
    expect(values('workflow.runs', 'outcome')).toEqual({ ok: 1, failed: 1 });
    expect(named('workflow.runs').every((d) => d['workflow'] === 'test.metrics')).toBe(true);
  });
});
