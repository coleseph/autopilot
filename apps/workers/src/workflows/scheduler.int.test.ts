/**
 * T-703: the job_runs scheduler against Postgres. Two schedulers run a job once per period, a
 * failure is recorded and retried next period, a task that dies mid-run loses its lease, an
 * overdue job runs once after downtime, a run past its timeout is aborted and recorded once it
 * settles, a run that ignores the abort keeps its lease (no second copy anywhere), stale checks
 * cover registered jobs only, and idle polls write no audit rows.
 */
import { AppError, SCHEDULED_JOB_NAMES, SCHEDULED_JOBS } from '@autopilot/contracts';
import { claimDueJobs, finishJobRun, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt, vi } from 'vitest';
import { createScheduler, type SchedulerLog, type ScheduledJobs } from './scheduled.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const JOB = 'privacy.retention_purge' as const;
const sleep = (ms: number) =>
  new Promise<void>((r) => {
    setTimeout(r, ms);
  });

describe.skipIf(DATABASE_URL === undefined)('T-703 scheduler leases', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const lines: { msg: string; fields: Record<string, unknown> }[] = [];
  const log: SchedulerLog = {
    info: (msg, fields) => lines.push({ msg, fields: { ...fields } }),
    warn: (msg, fields) => lines.push({ msg, fields: { ...fields } }),
    error: (msg, fields) => lines.push({ msg, fields: { ...fields } }),
  };
  // The other privacy jobs are reported as turned off, so checks in these tests are about JOB.
  const OTHER_PRIVACY = SCHEDULED_JOB_NAMES.filter(
    (n) => SCHEDULED_JOBS[n].role === 'privacy' && n !== JOB,
  );
  const state = async () =>
    (
      await tdb.pool.query<{
        due_in: number;
        locked_by: string | null;
        last_ok: boolean;
        last_error_code: string | null;
      }>(
        `SELECT extract(epoch FROM due_at - now())::float AS due_in, locked_by,
                last_ok_at IS NOT NULL AS last_ok, last_error_code FROM job_runs WHERE name = $1`,
        [JOB],
      )
    ).rows[0];
  const sched = (
    jobs: ScheduledJobs,
    everyMs: number,
    owner: string,
    timeoutMs = 5000,
    leaseMarginSeconds = 60,
  ) =>
    createScheduler({
      data,
      jobs,
      owner,
      log,
      role: 'privacy',
      disabled: OTHER_PRIVACY,
      tickMs: 50,
      random: () => 0,
      leaseMarginSeconds,
      cadence: { [JOB]: { everyMs, timeoutMs } },
    });

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 6 });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    await tdb.pool.query('DELETE FROM job_runs');
    lines.length = 0;
  });

  it('two schedulers: the job runs once per period, never twice at once (AC 1)', async () => {
    let runs = 0;
    let now = 0;
    let peak = 0;
    const jobs: ScheduledJobs = {
      [JOB]: {
        run: async () => {
          runs += 1;
          now += 1;
          peak = Math.max(peak, now);
          await sleep(100);
          now -= 1;
        },
      },
    };
    const stop = new AbortController();
    const a = sched(jobs, 2000, 'general:a:1:aaaa').run(stop.signal);
    const b = sched(jobs, 2000, 'general:b:2:bbbb').run(stop.signal);
    await sleep(4500); // runs at ~0 s, ~2.1 s and ~4.2 s
    stop.abort();
    await Promise.all([a, b]);
    expect(peak).toBe(1);
    expect(runs).toBeGreaterThanOrEqual(2);
    expect(runs).toBeLessThanOrEqual(3);
    expect(lines.filter((l) => l.fields['outcome'] === 'ok')).toHaveLength(runs);
    expect((await state())?.last_ok).toBe(true);
  });

  it('a job that throws records its code, is retried next period, and logs no message (AC 2)', async () => {
    let calls = 0;
    const jobs: ScheduledJobs = {
      [JOB]: {
        run: () => {
          calls += 1;
          return calls === 1
            ? Promise.reject(new AppError('internal', 'secret user@example.com'))
            : Promise.resolve();
        },
      },
    };
    const s = sched(jobs, 60_000, 'privacy:x:1:cccc');
    const stop = new AbortController();
    const loop = s.run(stop.signal);
    await sleep(300);
    let st = await state();
    expect(st?.last_error_code).toBe('internal');
    expect(st?.last_ok).toBe(false);
    expect(st?.due_in).toBeGreaterThan(55); // next period, not at once
    expect(calls).toBe(1);
    const failed = lines.find((l) => l.fields['outcome'] === 'failed');
    expect(failed?.fields).toMatchObject({
      event: 'scheduler.run',
      component: JOB,
      errorCode: 'internal',
    });
    expect(JSON.stringify(lines)).not.toContain('user@example.com');
    // Next period comes due.
    await tdb.pool.query('UPDATE job_runs SET due_at = now() WHERE name = $1', [JOB]);
    await sleep(300);
    stop.abort();
    await loop;
    st = await state();
    expect(calls).toBe(2);
    expect(st?.last_error_code).toBeNull();
    expect(st?.last_ok).toBe(true);
  });

  it('a task that dies mid-run loses the lease; another runs the job and the dead one cannot finish it', async () => {
    await tdb.pool.query(
      "INSERT INTO job_runs (name, due_at) VALUES ($1, now() - interval '1 second')",
      [JOB],
    );
    const req = { scope: 'job_scheduler' as const, reason: 'test', trace: testTraceOrigin() };
    const [dead] = await data.withSystemTx(req, (tx) =>
      claimDueJobs(tx, [JOB], 'privacy:dead:1:dddd', () => 1),
    );
    if (dead === undefined) throw new Error('no claim');
    let runs = 0;
    const s = sched(
      { [JOB]: { run: () => Promise.resolve(void (runs += 1)) } },
      60_000,
      'privacy:b:2:eeee',
    );
    expect(await s.tick()).toBe(0); // still leased
    await sleep(1200);
    expect(await s.tick()).toBe(1);
    await s.settled();
    expect(runs).toBe(1);
    expect(await data.withSystemTx(req, (tx) => finishJobRun(tx, dead, 60, null))).toBe(false);
    expect((await state())?.due_in).toBeGreaterThan(55);
  });

  it('after downtime an overdue job runs once, then keeps its period (catch-up bounded to one)', async () => {
    await tdb.pool.query(
      "INSERT INTO job_runs (name, due_at) VALUES ($1, now() - interval '3 days')",
      [JOB],
    );
    let runs = 0;
    const s = sched(
      { [JOB]: { run: () => Promise.resolve(void (runs += 1)) } },
      3_600_000,
      'privacy:c:1:ffff',
    );
    expect(await s.tick()).toBe(1);
    await s.settled();
    expect(await s.tick()).toBe(0);
    expect(runs).toBe(1);
    expect((await state())?.due_in).toBeGreaterThan(3500);
  });

  it('a run past its timeout is aborted, then recorded as timeout and released', async () => {
    await tdb.pool.query('INSERT INTO job_runs (name, due_at) VALUES ($1, now())', [JOB]);
    let sawAbort = false;
    const s = sched(
      {
        [JOB]: {
          run: (signal) =>
            new Promise((_, reject) => {
              signal.addEventListener('abort', () => {
                sawAbort = true;
                reject(new Error('aborted'));
              });
            }),
        },
      },
      60_000,
      'privacy:t:1:abcd',
      200,
    );
    expect(await s.tick()).toBe(1);
    await s.settled();
    expect(sawAbort).toBe(true);
    const st = await state();
    expect(st?.last_error_code).toBe('timeout');
    expect(st?.locked_by).toBeNull();
    expect(lines.find((l) => l.fields['outcome'] === 'failed')?.fields['errorCode']).toBe(
      'timeout',
    );
  });

  it('a run that ignores its timeout for longer than a period gets no second concurrent run', async () => {
    // Period 300 ms, timeout 200 ms, lease margin 1 s: the run ignores the abort for 3 s, well past
    // its lease and many periods. The lease is extended meanwhile, so the other task never claims.
    await tdb.pool.query('INSERT INTO job_runs (name, due_at) VALUES ($1, now())', [JOB]);
    let runs = 0;
    let now = 0;
    let peak = 0;
    const jobs: ScheduledJobs = {
      [JOB]: {
        run: async () => {
          runs += 1;
          now += 1;
          peak = Math.max(peak, now);
          await sleep(runs === 1 ? 3000 : 10);
          now -= 1;
        },
      },
    };
    const stop = new AbortController();
    const a = sched(jobs, 300, 'privacy:a:1:aaaa', 200, 1).run(stop.signal);
    const b = sched(jobs, 300, 'privacy:b:2:bbbb', 200, 1).run(stop.signal);
    await sleep(2800);
    expect(runs).toBe(1);
    expect((await state())?.locked_by).not.toBeNull();
    expect(lines.filter((l) => l.fields['outcome'] === 'abandoned')).toHaveLength(1);
    // Settled: recorded as timeout, released, and the next period runs normally. Waited for, because
    // a busy machine starts the run late and writes the outcome later than a fixed time allows.
    await vi.waitFor(
      () => {
        expect(lines.find((l) => l.fields['outcome'] === 'failed')?.fields['errorCode']).toBe(
          'timeout',
        );
      },
      { timeout: 8000, interval: 50 },
    );
    await vi.waitFor(
      () => {
        expect(runs).toBeGreaterThanOrEqual(2); // next period (due in whole seconds)
      },
      { timeout: 8000, interval: 50 },
    );
    stop.abort();
    await Promise.all([a, b]);
    expect(peak).toBe(1);
  });

  it('stale checks cover every job of the role: aged, unwired and turned off; never the other role', async () => {
    // retention_purge registered long ago and never succeeded.
    await tdb.pool.query(
      "INSERT INTO job_runs (name, due_at, created_at) VALUES ($1, now(), now() - interval '30 days')",
      [JOB],
    );
    const s = sched({ [JOB]: { run: () => Promise.resolve() } }, 86_400_000, 'privacy:s:1:abcd');
    expect(await s.checkStale()).toEqual({ stale: [JOB], disabled: OTHER_PRIVACY });
    expect(lines.find((l) => l.fields['event'] === 'scheduler.stale')?.fields).toMatchObject({
      component: JOB,
      outcome: 'stale',
    });
    expect(lines.find((l) => l.fields['event'] === 'scheduler.check')?.fields).toMatchObject({
      role: 'privacy',
      count: 1,
    });
    expect(
      lines
        .filter((l) => l.fields['event'] === 'scheduler.disabled')
        .map((l) => l.fields['component']),
    ).toEqual(OTHER_PRIVACY);
    // A recent success clears it.
    await tdb.pool.query('UPDATE job_runs SET last_ok_at = now() WHERE name = $1', [JOB]);
    expect((await s.checkStale()).stale).toEqual([]);

    // The general scheduler: the privacy job's stale row is not its business; a general job it
    // does not wire and nobody turned off is reported (unwired); a turned-off one is reported off.
    await tdb.pool.query('UPDATE job_runs SET last_ok_at = NULL WHERE name = $1', [JOB]);
    lines.length = 0;
    const general = createScheduler({
      data,
      jobs: {},
      owner: 'general:s:2:abcd',
      log,
      role: 'general',
      disabled: ['discovery.registry_health'],
    });
    const out = await general.checkStale();
    expect(out.disabled).toEqual(['discovery.registry_health']);
    expect(out.stale).not.toContain(JOB);
    expect(out.stale).toContain('discovery.enrich');
    expect(out.stale).not.toContain('discovery.registry_health');
    expect(
      lines.find(
        (l) =>
          l.fields['event'] === 'scheduler.stale' && l.fields['component'] === 'discovery.enrich',
      )?.fields,
    ).toMatchObject({ outcome: 'unwired' });
  });

  it('a long-poll job is stale after its own limit, not after two of its short periods', async () => {
    await tdb.pool.query(
      "INSERT INTO job_runs (name, due_at, created_at, last_ok_at) VALUES ($1, now(), now() - interval '1 day', now() - interval '60 seconds')",
      [JOB],
    );
    const poll = (staleAfterMs: number) =>
      createScheduler({
        data,
        jobs: { [JOB]: { run: () => Promise.resolve() } },
        owner: 'privacy:s:1:abcd',
        role: 'privacy',
        disabled: OTHER_PRIVACY,
        log,
        random: () => 0,
        cadence: { [JOB]: { everyMs: 1000, timeoutMs: 60_000, staleAfterMs } },
      });
    // 60 s since the last success: far past two 1 s periods, inside a 15 minute limit.
    expect((await poll(15 * 60_000).checkStale()).stale).toEqual([]);
    expect((await poll(30_000).checkStale()).stale).toEqual([JOB]);
  });

  it('idle polls write no audit rows; a claim and a finish write one each', async () => {
    await tdb.pool.query(
      "INSERT INTO job_runs (name, due_at) VALUES ($1, now() + interval '1 hour')",
      [JOB],
    );
    const before = await tdb.pool.query<{ n: string }>('SELECT count(*) AS n FROM audit_events');
    const s = sched({ [JOB]: { run: () => Promise.resolve() } }, 60_000, 'privacy:i:1:abcd');
    for (let i = 0; i < 20; i += 1) expect(await s.tick()).toBe(0);
    const after = await tdb.pool.query<{ n: string }>('SELECT count(*) AS n FROM audit_events');
    expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
    await tdb.pool.query('UPDATE job_runs SET due_at = now() WHERE name = $1', [JOB]);
    expect(await s.tick()).toBe(1);
    await s.settled();
    const reasons = await tdb.pool.query<{ reason: string }>(
      "SELECT reason FROM audit_events WHERE action = 'system_scope.use' ORDER BY created_at, id",
    );
    expect(reasons.rows.map((r) => r.reason).slice(-2)).toEqual([
      'scheduler claim (1 rows)',
      'scheduler finish (1 rows)',
    ]);
  });

  it('the app role and other scopes cannot read or write job_runs', async () => {
    await expect(
      data.withSystemTx({ scope: 'outbox_drain', reason: 't', trace: testTraceOrigin() }, (tx) =>
        claimDueJobs(tx, [JOB], 'x', () => 1),
      ),
    ).resolves.toEqual([]);
    const c = await tdb.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE autopilot_app');
      await expect(c.query('SELECT name FROM job_runs')).rejects.toThrow();
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
});
