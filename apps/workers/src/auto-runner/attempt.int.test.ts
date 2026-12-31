/**
 * T-409 orchestrator (design sections 5, 7, 11) against real Postgres with a fake launcher that
 * plays the runner through the same database functions the attempt API uses. Covers: a clean
 * submit, one retry before the click, demotion on a challenge, a refusal, no retry after the
 * click, an unknown outcome when the runner dies after the click, and the kill switch.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { originIt } from '@autopilot/observability/testing';
import { randomUUID } from 'node:crypto';
import type { ApplicationEvent } from '@autopilot/contracts';
import {
  applyTransition,
  beginSubmitIntent,
  claimBundle,
  parseAttemptToken,
  settleWithToken,
  type DataAccess,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
  browserAttempt,
  pairBrowser,
  setRouteAudience,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import {
  runAutoAttempt,
  type AutoControl,
  type AutoRunnerDeps,
  type RunnerLauncher,
} from './attempt.js';

const it = originIt(vitestIt);

const ctl: AutoControl = { step: (_n, fn) => fn(), sleep: () => Promise.resolve() };
const U = randomUUID();
const HOST = 'boards.greenhouse.io';

type Script = (token: string, data: DataAccess) => Promise<void>;

describe.skipIf(DATABASE_URL === undefined)('T-409 runAutoAttempt (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let jobId = '';
  let profileId = '';
  let matchId = '';
  let scripts: Script[] = [];
  let launches = 0;
  let killed = false;
  let available = true;
  let launchThrows = false;
  const released: string[] = [];

  const q = async <T extends object>(sql: string, args: unknown[] = []): Promise<T[]> =>
    (await tdb.pool.query<T>(sql, args)).rows;
  const sys = {
    scope: 'workflow_step' as const,
    userId: U,
    reason: 'test',
    trace: testTraceOrigin(),
  };

  const launcher: RunnerLauncher = {
    launch: async (req) => {
      launches += 1;
      if (launchThrows) throw new Error('no capacity');
      const script = scripts.shift();
      if (script) await script(req.token, data);
      return { taskArn: `arn:task/${req.attemptId}` };
    },
    status: () => Promise.resolve('stopped'),
    release: ({ taskArn: arn }) => {
      released.push(arn);
      return Promise.resolve();
    },
  };
  const deps = (): AutoRunnerDeps => ({
    data,
    launcher,
    autoAvailable: () => Promise.resolve(available),
    autoKilled: () => Promise.resolve(killed),
  });

  const newApp = async (): Promise<string> => {
    const id =
      (
        await q<{ id: string }>(
          "INSERT INTO applications (user_id, state, lane, ats, job_id, profile_id, match_id) VALUES ($1, 'queued', 'auto', 'greenhouse', $2, $3, $4) RETURNING id",
          [U, jobId, profileId, matchId],
        )
      )[0]?.id ?? '';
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
  const stateOf = async (id: string) =>
    (await q<{ state: string }>('SELECT state FROM applications WHERE id = $1', [id]))[0]?.state;
  const laneOf = async (id: string) =>
    (await q<{ lane: string }>('SELECT lane FROM applications WHERE id = $1', [id]))[0]?.lane;
  const run = (id: string) => runAutoAttempt(deps(), ctl, { userId: U, applicationId: id });
  const result = (outcome: string, challenge: string | null = null) => ({
    outcome,
    challenge,
    endHost: HOST,
    filled: 1,
    needsYou: 0,
    issues: 0,
  });

  /** A runner that serves the bundle, optionally clicks, then reports. */
  const runner =
    (opts: { click: boolean; report: object | null }): Script =>
    async (token, d) => {
      const p = parseAttemptToken(token);
      if (p === null) throw new Error('bad token');
      await d.withSystemTx(sys, (tx) => claimBundle(tx, p));
      if (opts.click)
        await d.withSystemTx(sys, async (tx) => {
          await beginSubmitIntent(tx, p);
          const row = (
            await tx.execute<{ application_id: string }>(
              `SELECT application_id FROM auto_attempts WHERE id = '${p.attemptId}'` as never,
            )
          ).rows[0];
          await applyTransition(tx, {
            applicationId: row?.application_id ?? '',
            event: 'start_submit',
            actor: 'worker:auto_runner',
            trace: testTraceOrigin(),
          });
        });
      if (opts.report !== null)
        await d.withSystemTx(sys, (tx) => settleWithToken(tx, p, opts.report));
    };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      U,
      'w_u',
      'u@x.test',
    ]);
    const company = (
      await q<{ id: string }>(
        "INSERT INTO companies (name, normalized_name) VALUES ('Acme', 'acme') RETURNING id",
      )
    )[0]?.id;
    const board = (
      await q<{ id: string }>(
        "INSERT INTO company_boards (company_id, ats, slug) VALUES ($1, 'greenhouse', 'acme') RETURNING id",
        [company],
      )
    )[0]?.id;
    jobId =
      (
        await q<{ id: string }>(
          "INSERT INTO jobs (title, company_id, board_id, external_id, canonical_url, terms_flags) VALUES ('Engineer', $1, $2, '123', $3, $4::jsonb) RETURNING id",
          [company, board, `https://${HOST}/acme/jobs/123`, JSON.stringify(TEST_TERMS_FLAGS)],
        )
      )[0]?.id ?? '';
    profileId =
      (
        await q<{ id: string }>(
          "INSERT INTO profiles (user_id, name, is_default, autonomy, daily_cap, weekly_cap, fit_threshold) VALUES ($1, 'main', true, 'auto', 5, 25, 50) RETURNING id",
          [U],
        )
      )[0]?.id ?? '';
    matchId =
      (
        await q<{ id: string }>(
          "INSERT INTO matches (user_id, profile_id, job_id, score, lane, policy_version, status) VALUES ($1, $2, $3, 90, 'auto', 'lane-v1', 'new') RETURNING id",
          [U, profileId, jobId],
        )
      )[0]?.id ?? '';
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  const reset = () => {
    scripts = [];
    launches = 0;
    killed = false;
    available = true;
    launchThrows = false;
    released.length = 0;
  };

  it('reports a submitted attempt and changes nothing itself: the attempt API owns that move', async () => {
    reset();
    const id = await newApp();
    // The attempt API (its own tests) records the snapshot and applies submit_succeeded.
    scripts = [runner({ click: true, report: result('submitted') })];
    const out = await run(id);
    expect(out).toBe('submitted');
    expect(await stateOf(id)).toBe('submitting');
    expect(released).toHaveLength(1);
  });

  it('retries once when the first runner fails before the click, then submits', async () => {
    reset();
    const id = await newApp();
    scripts = [runner({ click: false, report: result('failed') })];
    // second attempt: a runner that reports aborted too -> retries exhausted, demoted
    scripts.push(runner({ click: false, report: result('aborted') }));
    expect(await run(id)).toBe('demoted');
    expect(launches).toBe(2);
    expect(await stateOf(id)).toBe('awaiting_review');
    expect(await laneOf(id)).toBe('one_tap');
  });

  it('demotes on a challenge before the click and does not retry', async () => {
    reset();
    const id = await newApp();
    scripts = [runner({ click: false, report: result('challenge', 'captcha') })];
    expect(await run(id)).toBe('demoted');
    expect(launches).toBe(1);
    expect(await stateOf(id)).toBe('awaiting_review');
  });

  it('demotes a refused attempt to One-tap', async () => {
    reset();
    const id = await newApp();
    scripts = [
      runner({
        click: false,
        report: { ...result('refused'), reasons: ['untrusted_required'] },
      }),
    ];
    expect(await run(id)).toBe('demoted');
    expect(await laneOf(id)).toBe('one_tap');
  });

  it('after a click, a challenge is submit_interrupted with a needs-you item and no retry', async () => {
    reset();
    const id = await newApp();
    scripts = [runner({ click: true, report: result('challenge', 'captcha') })];
    expect(await run(id)).toBe('interrupted');
    expect(launches).toBe(1);
    expect(await stateOf(id)).toBe('needs_you');
    const items = await q<{ reason: string }>(
      'SELECT reason FROM needs_you_items WHERE application_id = $1 AND resolved_at IS NULL',
      [id],
    );
    expect(items.map((i) => i.reason)).toEqual(['submit_interrupted']);
  });

  it('a runner that dies after the click is an unknown outcome, never retried', async () => {
    reset();
    const id = await newApp();
    scripts = [runner({ click: true, report: null })];
    expect(await run(id)).toBe('unknown');
    expect(launches).toBe(1);
    expect(await stateOf(id)).toBe('failed_final');
  });

  it('a runner that dies before the click is retried once', async () => {
    reset();
    const id = await newApp();
    scripts = [
      runner({ click: false, report: null }),
      runner({ click: false, report: result('challenge', 'login_wall') }),
    ];
    expect(await run(id)).toBe('demoted');
    expect(launches).toBe(2);
  });

  it('launches nothing and demotes when Auto is killed or unavailable', async () => {
    reset();
    killed = true;
    const a = await newApp();
    expect(await run(a)).toBe('demoted');
    expect(launches).toBe(0);
    expect(await laneOf(a)).toBe('one_tap');
    reset();
    available = false;
    const b = await newApp();
    expect(await run(b)).toBe('demoted');
    expect(launches).toBe(0);
  });

  it('T-957: closed to the runner but open to the paired browser, the application waits for it', async () => {
    await setRouteAudience(tdb.pool, 'extension', 'everyone');
    await pairBrowser(tdb.pool, U);
    reset();
    available = false;
    try {
      const id = await newApp();
      expect(await run(id)).toBe('skipped');
      expect(await stateOf(id)).toBe('auto_ready');
      // The kill switch stops the browser too: the application goes to one click.
      killed = true;
      expect(await run(id)).toBe('demoted');
      reset();
      // An attempt the browser holds is never closed or replaced by the runner.
      const held = await newApp();
      await browserAttempt(tdb.pool, U, held);
      expect(await run(held)).toBe('skipped');
      expect(launches).toBe(0);
      expect(
        (await q<{ n: number }>("SELECT 1 AS n FROM auto_attempts WHERE state = 'bundle_served'"))
          .length,
      ).toBe(1);
    } finally {
      reset();
      await setRouteAudience(tdb.pool, 'extension', 'nobody');
      await q('DELETE FROM extension_pairings');
    }
  });

  it('CO-17: a target host on no vendor exact list gets no token or task, is audited and demoted', async () => {
    reset();
    const saved = jobId;
    jobId =
      (
        await q<{ id: string }>(
          `INSERT INTO jobs (title, company_id, board_id, external_id, canonical_url, terms_flags)
             SELECT title, company_id, board_id, 'evil-1', 'https://evilboards.greenhouse.io/acme/jobs/1', terms_flags
               FROM jobs WHERE id = $1 RETURNING id`,
          [saved],
        )
      )[0]?.id ?? '';
    try {
      const id = await newApp();
      expect(await run(id)).toBe('demoted');
      expect(launches).toBe(0);
      expect(await laneOf(id)).toBe('one_tap');
      const attempts = await q('SELECT id FROM auto_attempts WHERE application_id = $1', [id]);
      expect(attempts).toEqual([]);
      const audit = await q<{ action: string; target_id: string; reason: string }>(
        "SELECT action, target_id, reason FROM audit_events WHERE action = 'auto.launch_refused' AND target_id = $1",
        [id],
      );
      expect(audit).toEqual([{ action: 'auto.launch_refused', target_id: id, reason: 'guard' }]);
    } finally {
      jobId = saved;
    }
  });

  it('a launch failure counts as a failed attempt and demotes after the retry', async () => {
    reset();
    launchThrows = true;
    const id = await newApp();
    expect(await run(id)).toBe('demoted');
    expect(launches).toBe(2);
    expect(await stateOf(id)).toBe('awaiting_review');
  });

  it('a submit report without the click gate is never retried', async () => {
    reset();
    const id = await newApp();
    // What the attempt API stores when a runner claims a submit it never passed the gate for.
    scripts = [
      runner({
        click: false,
        report: { ...result('refused'), reasons: ['submit_without_intent'] },
      }),
      runner({ click: false, report: result('submitted') }),
    ];
    expect(await run(id)).toBe('demoted');
    expect(launches).toBe(1);
    expect(await laneOf(id)).toBe('one_tap');
  });

  it('skips an application that is no longer auto_ready', async () => {
    reset();
    const id = await newApp();
    await data.withUserTx(U, (tx) =>
      applyTransition(tx, {
        applicationId: id,
        event: 'withdraw',
        actor: `user:${U}`,
        trace: testTraceOrigin(),
      }),
    );
    expect(await run(id)).toBe('skipped');
    expect(launches).toBe(0);
  });

  it('T-952 AC 3: an Auto send for a role already sent through another copy launches nothing', async () => {
    reset();
    const mk = async (dup: string | null): Promise<string> =>
      (
        await q<{ id: string }>(
          "INSERT INTO jobs (title, external_id, canonical_url, terms_flags, duplicate_of) VALUES ('Engineer', $1, $2, $3::jsonb, $4) RETURNING id",
          [
            randomUUID(),
            `https://${HOST}/acme/jobs/${randomUUID()}`,
            JSON.stringify(TEST_TERMS_FLAGS),
            dup,
          ],
        )
      )[0]?.id ?? '';
    const root = await mk(null);
    const copy = await mk(root);
    const onJob = async (job: string, events: readonly ApplicationEvent[]): Promise<string> => {
      const id =
        (
          await q<{ id: string }>(
            "INSERT INTO applications (user_id, state, lane, ats, job_id, profile_id) VALUES ($1, 'queued', 'auto', 'greenhouse', $2, $3) RETURNING id",
            [U, job, profileId],
          )
        )[0]?.id ?? '';
      await data.withUserTx(U, async (tx) => {
        for (const event of events)
          await applyTransition(tx, {
            applicationId: id,
            event,
            actor: 'system',
            trace: testTraceOrigin(),
          });
      });
      return id;
    };
    const ready = ['start_draft', 'draft_ready', 'route_to_lane'] as const;
    await onJob(root, [...ready, 'start_submit']);
    const id = await onJob(copy, ready);
    expect(await run(id)).toBe('skipped');
    expect(launches).toBe(0);
    expect(await stateOf(id)).toBe('needs_you');
    const items = await q<{ reason: string }>(
      'SELECT reason FROM needs_you_items WHERE application_id = $1 AND resolved_at IS NULL',
      [id],
    );
    expect(items).toEqual([{ reason: 'duplicate_applied' }]);
  });
});
