/**
 * T-759 AC 1 and AC 2 against real Postgres, with the production reader of the runner's gate
 * (`isRunnerRouteOpen`: the T-959 switch of the application's hiring system) and a fake launcher that
 * plays the runner through the database functions the attempt API uses. Nothing here reaches a
 * hiring system: the hosts are only names in rows.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { originIt } from '@autopilot/observability/testing';
import { randomUUID } from 'node:crypto';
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
import { isRunnerRouteOpen } from './route.js';

const it = originIt(vitestIt);
const ctl: AutoControl = { step: (_n, fn) => fn(), sleep: () => Promise.resolve() };
const U = randomUUID();
const SYSTEMS = [
  ['greenhouse', 'boards.greenhouse.io'],
  ['lever', 'jobs.lever.co'],
  ['ashby', 'jobs.ashbyhq.com'],
] as const;
type System = (typeof SYSTEMS)[number][0];

describe.skipIf(DATABASE_URL === undefined)('T-759 the runner goes first (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let profileId = '';
  const launched: string[] = [];
  const q = async <T extends object>(sql: string, args: unknown[] = []): Promise<T[]> =>
    (await tdb.pool.query<T>(sql, args)).rows;
  const one = async (sql: string, args: unknown[] = []) =>
    (await q<{ id: string }>(sql, args))[0]?.id ?? '';
  const sys = {
    scope: 'workflow_step' as const,
    userId: U,
    reason: 'test',
    trace: testTraceOrigin(),
  };

  /** Set by a test: the runner meets this check, before or after its click, and reports it. */
  let stop: { readonly at: string; readonly clicked: boolean } | null = null;

  /** The runner: serves the bundle, clicks and reports a submit, as the attempt API would record. */
  const launcher: RunnerLauncher = {
    launch: async (req) => {
      launched.push(req.targetHost);
      const p = parseAttemptToken(req.token);
      if (p === null) throw new Error('bad token');
      await data.withSystemTx(sys, (tx) => claimBundle(tx, p));
      if (stop?.clicked !== false)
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
          outcome: stop === null ? 'submitted' : 'challenge',
          challenge: stop === null ? null : stop.at,
          endHost: req.targetHost,
          filled: 1,
          needsYou: 0,
          issues: 0,
        }),
      );
      return { taskArn: `arn:task/${req.attemptId}` };
    },
    status: () => Promise.resolve('stopped'),
    release: () => Promise.resolve(),
  };
  const deps = (gate?: AutoRunnerDeps['autoAvailable']): AutoRunnerDeps => ({
    data,
    launcher,
    autoAvailable: gate ?? isRunnerRouteOpen(data),
    autoKilled: () => Promise.resolve(false),
  });
  const run = (id: string, gate?: AutoRunnerDeps['autoAvailable']) =>
    runAutoAttempt(deps(gate), ctl, { userId: U, applicationId: id });

  const newApp = async (system: System, host: string): Promise<string> => {
    const tag = randomUUID().slice(0, 8);
    const company = await one(
      'INSERT INTO companies (name, normalized_name) VALUES ($1, $1) RETURNING id',
      [`co-${tag}`],
    );
    const board = await one(
      'INSERT INTO company_boards (company_id, ats, slug) VALUES ($1, $2, $3) RETURNING id',
      [company, system, `b-${tag}`],
    );
    const job = await one(
      "INSERT INTO jobs (title, company_id, board_id, external_id, canonical_url, terms_flags) VALUES ('Engineer', $1, $2, $3, $4, $5::jsonb) RETURNING id",
      [company, board, tag, `https://${host}/acme/${tag}`, JSON.stringify(TEST_TERMS_FLAGS)],
    );
    const match = await one(
      "INSERT INTO matches (user_id, profile_id, job_id, score, lane, policy_version, status) VALUES ($1, $2, $3, 90, 'auto', 'lane-v1', 'new') RETURNING id",
      [U, profileId, job],
    );
    const id = await one(
      "INSERT INTO applications (user_id, state, lane, ats, job_id, profile_id, match_id) VALUES ($1, 'queued', 'auto', $2, $3, $4, $5) RETURNING id",
      [U, system, job, profileId, match],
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
  const stateOf = async (id: string) =>
    (await q<{ state: string }>('SELECT state FROM applications WHERE id = $1', [id]))[0]?.state;
  const attemptsOf = (id: string) =>
    q<{ channel: string; state: string }>(
      'SELECT channel, state FROM auto_attempts WHERE application_id = $1',
      [id],
    );
  const lastReason = async (id: string) =>
    (
      await q<{ event: string; reason: string | null; actor: string }>(
        'SELECT event, reason, actor FROM application_events WHERE application_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1',
        [id],
      )
    )[0];

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      U,
      'w_u',
      'u@x.test',
    ]);
    profileId = await one(
      "INSERT INTO profiles (user_id, name, is_default, autonomy, daily_cap, weekly_cap, fit_threshold) VALUES ($1, 'main', true, 'auto', 5, 25, 50) RETURNING id",
      [U],
    );
  }, 60_000);
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('T-759 AC 1: with no browser paired, the runner sends on each of the three systems and it is recorded once', async () => {
    for (const [system, host] of SYSTEMS) {
      await setRouteAudience(tdb.pool, 'runner', 'everyone', false, system);
      launched.length = 0;
      const id = await newApp(system, host);
      expect(await run(id)).toBe('submitted');
      expect(launched).toEqual([host]);
      expect(await attemptsOf(id)).toEqual([{ channel: 'runner', state: 'settled' }]);
      // The same `workflow.submit` row delivered again starts no second runner.
      expect(await run(id)).toBe('skipped');
      expect(launched).toEqual([host]);
      expect(await attemptsOf(id)).toHaveLength(1);
      await setRouteAudience(tdb.pool, 'runner', 'nobody', false, system);
    }
  });

  it('T-759 AC 1: with a browser paired and its route open, the runner still goes first', async () => {
    await setRouteAudience(tdb.pool, 'runner', 'everyone');
    await setRouteAudience(tdb.pool, 'extension', 'everyone');
    await pairBrowser(tdb.pool, U);
    try {
      launched.length = 0;
      const id = await newApp('greenhouse', 'boards.greenhouse.io');
      expect(await run(id)).toBe('submitted');
      expect(await attemptsOf(id)).toEqual([{ channel: 'runner', state: 'settled' }]);
    } finally {
      await setRouteAudience(tdb.pool, 'runner', 'nobody');
      await setRouteAudience(tdb.pool, 'extension', 'nobody');
      await q('DELETE FROM extension_pairings');
    }
  });

  it('T-759 AC 2: with the runner’s switch closed for that system nothing is sent by it, and the reason is kept', async () => {
    // Open on another system only: the switch is read for the application's own system.
    await setRouteAudience(tdb.pool, 'runner', 'everyone', false, 'lever');
    try {
      launched.length = 0;
      const id = await newApp('greenhouse', 'boards.greenhouse.io');
      expect(await run(id)).toBe('demoted');
      expect(launched).toEqual([]);
      expect(await attemptsOf(id)).toEqual([]);
      expect(await stateOf(id)).toBe('awaiting_review');
      expect(await lastReason(id)).toEqual({
        event: 'demote_lane',
        reason: 'send_route_closed',
        actor: 'worker:auto_runner',
      });
    } finally {
      await setRouteAudience(tdb.pool, 'runner', 'nobody', false, 'lever');
    }
  });

  it('T-759 AC 2: a switch that cannot be read sends nothing either, with the same reason', async () => {
    launched.length = 0;
    const id = await newApp('ashby', 'jobs.ashbyhq.com');
    expect(await run(id, () => Promise.reject(new Error('switch unreadable')))).toBe('demoted');
    expect(launched).toEqual([]);
    expect(await attemptsOf(id)).toEqual([]);
    expect((await lastReason(id))?.reason).toBe('send_route_closed');
  });

  it('T-759 AC 2: the gate reader is closed for another person’s application and for a system the runner does not serve', async () => {
    await setRouteAudience(tdb.pool, 'runner', 'everyone');
    try {
      const mine = await newApp('greenhouse', 'boards.greenhouse.io');
      const gate = isRunnerRouteOpen(data);
      expect(await gate(U, mine)).toBe(true);
      const other = randomUUID();
      await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        other,
        'w_o',
        'o@x.test',
      ]);
      expect(await gate(other, mine)).toBe(false);
      await q("UPDATE applications SET ats = 'workday' WHERE id = $1", [mine]);
      expect(await gate(U, mine)).toBe(false);
    } finally {
      await setRouteAudience(tdb.pool, 'runner', 'nobody');
    }
  });

  it.each([
    ['a visible check', 'captcha'],
    ['a login page', 'login_wall'],
    ['an emailed code', 'email_code'],
  ])(
    "T-759 AC 4: %s before the click ends the attempt: one task, no second try, and the application is the person's to send",
    async (_what, at) => {
      await setRouteAudience(tdb.pool, 'runner', 'everyone', false, 'greenhouse');
      launched.length = 0;
      stop = { at, clicked: false };
      const id = await newApp('greenhouse', SYSTEMS[0][1]);
      try {
        expect(await run(id)).toBe('demoted');
      } finally {
        stop = null;
      }
      expect(launched).toHaveLength(1);
      expect(await q('SELECT state, lane FROM applications WHERE id = $1', [id])).toEqual([
        { state: 'awaiting_review', lane: 'one_tap' },
      ]);
      expect(await lastReason(id)).toMatchObject({
        event: 'demote_lane',
        reason: 'captcha_or_login_wall',
      });
    },
  );

  it('T-759 AC 4: an emailed code after the click ends the attempt: no second task, the person is asked to look, and the lane is one click from then on', async () => {
    await setRouteAudience(tdb.pool, 'runner', 'everyone', false, 'greenhouse');
    launched.length = 0;
    stop = { at: 'email_code', clicked: true };
    const id = await newApp('greenhouse', SYSTEMS[0][1]);
    try {
      expect(await run(id)).toBe('interrupted');
    } finally {
      stop = null;
    }
    expect(launched).toHaveLength(1);
    expect(await q('SELECT state, lane FROM applications WHERE id = $1', [id])).toEqual([
      { state: 'needs_you', lane: 'one_tap' },
    ]);
    expect(
      await q(
        'SELECT reason FROM needs_you_items WHERE application_id = $1 AND resolved_at IS NULL',
        [id],
      ),
    ).toEqual([{ reason: 'submit_interrupted' }]);
  });
});
