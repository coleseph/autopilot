/**
 * T-759: the cap on runner attempts at once per hiring system, against real Postgres. The cap is
 * the number of places in `auto_runner_slots`; an attempt at the cap waits and is sent later.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import {
  AUTO_MAX_CONCURRENT_ATTEMPTS_PER_VENDOR as CAP,
  AUTO_VENDORS,
} from '@autopilot/contracts/auto-egress';
import { originIt } from '@autopilot/observability/testing';
import { randomUUID } from 'node:crypto';
import {
  applyTransition,
  beginSubmitIntent,
  claimBundle,
  freeRunnerSlot,
  issueAttempt,
  newAttemptToken,
  parseAttemptToken,
  runnerSlotsInUse,
  settleWithToken,
  takeRunnerSlot,
  type DataAccess,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import { runAutoAttempt, type AutoControl, type RunnerLauncher } from './attempt.js';
import { CAP_WAIT_MS } from './cap.js';

const it = originIt(vitestIt);
const U = randomUUID();
const HOST = 'boards.greenhouse.io';

describe.skipIf(DATABASE_URL === undefined)('T-759 the cap on attempts at once', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let ids = { job: '', profile: '', match: '' };
  let launches = 0;
  let launchThrows = false;
  let releaseThrows = false;
  let launchThrowsAfterStart = false;
  let killed = false;
  const sys = {
    scope: 'workflow_step' as const,
    userId: U,
    reason: 'test',
    trace: testTraceOrigin(),
  };
  const q = async <T extends object>(sql: string, args: unknown[] = []): Promise<T[]> =>
    (await tdb.pool.query<T>(sql, args)).rows;
  const one = async (sql: string, args: unknown[]) =>
    (await q<{ id: string }>(sql, args))[0]?.id ?? '';
  const inUse = (vendor: string) => data.withSystemTx(sys, (tx) => runnerSlotsInUse(tx, vendor));
  const take = (vendor: string) =>
    data.withSystemTx(sys, (tx) => takeRunnerSlot(tx, vendor, randomUUID()));
  /** Fills every place of a system with other people's attempts; returns one holder to free. */
  const fill = async (vendor: string): Promise<string> => {
    const holder = randomUUID();
    await q(
      `UPDATE auto_runner_slots SET attempt_id = CASE WHEN slot = 1 THEN $2::uuid ELSE uuid_generate_v7() END,
              held_until = now() + interval '10 minutes' WHERE vendor = $1`,
      [vendor, holder],
    );
    return holder;
  };

  /** A runner that serves the bundle, clicks and reports a submit. */
  const launcher: RunnerLauncher = {
    launch: async (req) => {
      launches += 1;
      if (launchThrows) throw new Error('no capacity');
      if (launchThrowsAfterStart) {
        // The task started, then the call timed out: the caller cannot know it is running.
        throw new Error('RunTask timed out');
      }
      const p = parseAttemptToken(req.token);
      if (p === null) throw new Error('bad token');
      await data.withSystemTx(sys, (tx) => claimBundle(tx, p));
      await data.withSystemTx(sys, async (tx) => {
        await beginSubmitIntent(tx, p);
        await applyTransition(tx, {
          applicationId: req.applicationId,
          event: 'start_submit',
          actor: 'worker:auto_runner',
          trace: testTraceOrigin(),
        });
      });
      await data.withSystemTx(sys, (tx) =>
        settleWithToken(tx, p, {
          outcome: 'submitted',
          challenge: null,
          endHost: HOST,
          filled: 1,
          needsYou: 0,
          issues: 0,
        }),
      );
      return { taskArn: `arn:task/${req.attemptId}` };
    },
    status: () => Promise.resolve('stopped'),
    release: () =>
      releaseThrows ? Promise.reject(new Error('StopTask failed')) : Promise.resolve(),
  };
  const warned: string[] = [];
  const run = (id: string, ctl: AutoControl) =>
    runAutoAttempt(
      {
        data,
        launcher,
        autoAvailable: () => Promise.resolve(true),
        autoKilled: () => Promise.resolve(killed),
        logger: { warn: (event: string) => void warned.push(event) },
      },
      ctl,
      { userId: U, applicationId: id },
    );
  const newApp = async (): Promise<string> => {
    const id = await one(
      "INSERT INTO applications (user_id, state, lane, ats, job_id, profile_id, match_id) VALUES ($1, 'queued', 'auto', 'greenhouse', $2, $3, $4) RETURNING id",
      [U, ids.job, ids.profile, ids.match],
    );
    await data.withUserTx(U, async (tx) => {
      for (const event of ['start_draft', 'draft_ready', 'route_to_lane'] as const)
        await applyTransition(tx, {
          applicationId: id,
          event,
          actor: 'system',
          trace: testTraceOrigin(),
        });
    });
    return id;
  };
  const app = async (id: string) =>
    (
      await q<{ state: string; lane: string }>(
        'SELECT state, lane FROM applications WHERE id = $1',
        [id],
      )
    )[0];
  const attempts = async (id: string) =>
    (await q('SELECT 1 FROM auto_attempts WHERE application_id = $1', [id])).length;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 12 });
    await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      U,
      'w_cap',
      'cap@x.test',
    ]);
    const company = await one(
      "INSERT INTO companies (name, normalized_name) VALUES ('Acme', 'acme') RETURNING id",
      [],
    );
    const board = await one(
      "INSERT INTO company_boards (company_id, ats, slug) VALUES ($1, 'greenhouse', 'acme') RETURNING id",
      [company],
    );
    const job = await one(
      "INSERT INTO jobs (title, company_id, board_id, external_id, canonical_url, terms_flags) VALUES ('Engineer', $1, $2, '123', $3, $4::jsonb) RETURNING id",
      [company, board, `https://${HOST}/acme/jobs/123`, JSON.stringify(TEST_TERMS_FLAGS)],
    );
    const profile = await one(
      "INSERT INTO profiles (user_id, name, is_default, autonomy, daily_cap, weekly_cap, fit_threshold) VALUES ($1, 'main', true, 'auto', 5, 25, 50) RETURNING id",
      [U],
    );
    const match = await one(
      "INSERT INTO matches (user_id, profile_id, job_id, score, lane, policy_version, status) VALUES ($1, $2, $3, 90, 'auto', 'lane-v1', 'new') RETURNING id",
      [U, profile, job],
    );
    ids = { job, profile, match };
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    launches = 0;
    launchThrows = false;
    releaseThrows = false;
    launchThrowsAfterStart = false;
    killed = false;
    await q('UPDATE auto_runner_slots SET attempt_id = NULL, held_until = NULL');
  });

  it('has exactly the cap in places for each hiring system the runner serves', async () => {
    const rows = await q<{ vendor: string; n: number }>(
      'SELECT vendor, count(*)::int AS n FROM auto_runner_slots GROUP BY vendor ORDER BY vendor',
    );
    expect(rows).toEqual([...AUTO_VENDORS].sort().map((vendor) => ({ vendor, n: CAP })));
  });

  it('refuses number 26 when many launches ask at the same moment, and other systems are not touched', async () => {
    const asked = await Promise.all(Array.from({ length: CAP + 15 }, () => take('greenhouse')));
    expect(asked.filter(Boolean)).toHaveLength(CAP);
    expect(await inUse('greenhouse')).toBe(CAP);
    expect(await take('greenhouse')).toBe(false);
    expect(await inUse('lever')).toBe(0);
    expect(await take('lever')).toBe(true);
    // A system the runner does not serve has no places at all.
    expect(await take('workday')).toBe(false);
  });

  it('a place that was given back, or whose time ran out, can be taken again; one attempt holds one place', async () => {
    const holder = await fill('greenhouse');
    expect(await take('greenhouse')).toBe(false);
    await data.withSystemTx(sys, (tx) => freeRunnerSlot(tx, holder));
    await data.withSystemTx(sys, (tx) => freeRunnerSlot(tx, holder));
    expect(await take('greenhouse')).toBe(true);
    expect(await take('greenhouse')).toBe(false);
    await q(
      "UPDATE auto_runner_slots SET held_until = now() - interval '1 second' WHERE vendor = 'greenhouse' AND slot = 7",
    );
    expect(await inUse('greenhouse')).toBe(CAP - 1);
    expect(await take('greenhouse')).toBe(true);
    const twice = randomUUID();
    await data.withSystemTx(sys, (tx) => takeRunnerSlot(tx, 'lever', twice));
    await expect(
      data.withSystemTx(sys, (tx) => takeRunnerSlot(tx, 'lever', twice)),
    ).rejects.toThrow();
  });

  it('at the cap the attempt waits its turn and is sent later: no press is asked for and nothing is issued while it waits', async () => {
    const holder = await fill('greenhouse');
    const id = await newApp();
    const slept: number[] = [];
    const seen: { attempts: number; app: Awaited<ReturnType<typeof app>> }[] = [];
    const ctl: AutoControl = {
      step: (_n, fn) => fn(),
      sleep: async (ms) => {
        slept.push(ms);
        if (ms !== CAP_WAIT_MS) return;
        seen.push({ attempts: await attempts(id), app: await app(id) });
        // Someone else's attempt ends during the third wait.
        if (seen.length === 3) await data.withSystemTx(sys, (tx) => freeRunnerSlot(tx, holder));
      },
    };
    expect(await run(id, ctl)).toBe('submitted');
    expect(slept.filter((ms) => ms === CAP_WAIT_MS)).toHaveLength(3);
    // While it waited: still ready for the runner in the Auto lane, with no token and no task.
    for (const s of seen)
      expect(s).toEqual({ attempts: 0, app: { state: 'auto_ready', lane: 'auto' } });
    expect(launches).toBe(1);
    expect(await attempts(id)).toBe(1);
    // Its own place went back once the task was released.
    expect(await inUse('greenhouse')).toBe(CAP - 1);
  });

  it('a waiting attempt still obeys the kill switch, and a launch that is refused before a task starts is not served', async () => {
    await fill('greenhouse');
    const waiting = await newApp();
    const ctl: AutoControl = {
      step: (_n, fn) => fn(),
      sleep: (ms) => {
        if (ms === CAP_WAIT_MS) killed = true;
        return Promise.resolve();
      },
    };
    expect(await run(waiting, ctl)).toBe('demoted');
    expect(launches).toBe(0);
    expect(await attempts(waiting)).toBe(0);

    killed = false;
    launchThrows = true;
    await q('UPDATE auto_runner_slots SET attempt_id = NULL, held_until = NULL');
    const failing = await newApp();
    await run(failing, { step: (_n, fn) => fn(), sleep: () => Promise.resolve() });
    expect(launches).toBe(2);
  });

  // W2/Security on #1020: a place is given back only when the task is known to be stopped or was
  // surely never started. Otherwise it lapses at held_until, after the runner has ended itself.
  it('a launch that fails keeps its place: the task may have started (RunTask timed out)', async () => {
    launchThrowsAfterStart = true;
    await run(await newApp(), { step: (_n, fn) => fn(), sleep: () => Promise.resolve() });
    expect(launches).toBeGreaterThan(0);
    expect(await inUse('greenhouse')).toBe(launches);
  });

  it('a task that could not be stopped keeps its place', async () => {
    releaseThrows = true;
    expect(
      await run(await newApp(), { step: (_n, fn) => fn(), sleep: () => Promise.resolve() }),
    ).toBe('submitted');
    expect(await inUse('greenhouse')).toBe(1);
    expect(warned).toContain('auto.release_failed');
    // When it is stopped, the place goes back.
    releaseThrows = false;
    expect(
      await run(await newApp(), { step: (_n, fn) => fn(), sleep: () => Promise.resolve() }),
    ).toBe('submitted');
    expect(await inUse('greenhouse')).toBe(1);
  });

  it('a replay that closes an open attempt as died does not give its place back', async () => {
    const id = await newApp();
    const token = newAttemptToken(U);
    await data.withSystemTx(sys, async (tx) => {
      expect(await takeRunnerSlot(tx, 'greenhouse', token.attemptId)).toBe(true);
      await issueAttempt(tx, { userId: U, applicationId: id, targetHost: HOST, token });
    });
    expect(await run(id, { step: (_n, fn) => fn(), sleep: () => Promise.resolve() })).toBe(
      'submitted',
    );
    // The closed attempt still holds its place until it lapses; the new attempt's was freed.
    expect(await inUse('greenhouse')).toBe(1);
    const held = await q<{ attempt_id: string }>(
      "SELECT attempt_id FROM auto_runner_slots WHERE vendor = 'greenhouse' AND attempt_id IS NOT NULL",
    );
    expect(held.map((r) => r.attempt_id)).toEqual([token.attemptId]);
  });
});
