/**
 * T-956 part 4 at the click gate, against real Postgres 16: the Auto runner's `submit-intent` step
 * runs the lane policy v2 under the approval row lock (D10 order: the approval row, then the
 * application) and moves a send that may not go out: it waits until tomorrow, is skipped, or goes
 * to the person's review. Own file and database, so the counts of the day are its own.
 */
/* eslint-disable max-lines -- one Postgres fixture and one setup shared by every case of the last check; a split would copy it */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { greenhouse } from '@autopilot/ats-adapters';
import { SEND_APPROVAL_VERSION, type SendScope } from '@autopilot/contracts';
import { UserKey } from '@autopilot/crypto';
import {
  applyTransition,
  issueAttempt,
  newAttemptToken,
  recordFormSchema,
  saveApplicationAnswer,
  writeGrant,
  type DataAccess,
  type DataAccessHandle,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  insertTestSnapshot,
  seedApplication,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { installTestTracer } from '@autopilot/observability/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDeps } from '../../test/helpers';
import { confirmTermsForTest, EMAIL_ONLY_FORM } from '../../test/terms';
import { buildApp } from '../app';
import type { Database } from '../deps';
import { createAutoAttemptService } from './service';

const A = randomUUID();
const JOB_URL = 'https://boards.greenhouse.io/acme/jobs/123';
const HOST = 'boards.greenhouse.io';
interface Made {
  readonly appId: string;
  readonly jobId: string;
  readonly token: string;
}

describe.skipIf(DATABASE_URL === undefined)('T-956 the last check before a send', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let worker: DataAccessHandle;
  let app: FastifyInstance;
  let company = '';
  let baseJob = '';
  let profileId = '';
  let secondProfile = '';
  const key = new UserKey(A, 1, randomBytes(32));

  const q = async <T extends object>(sql: string, args: unknown[] = []): Promise<T[]> =>
    (await tdb.pool.query<T>(sql, args)).rows;
  const one = async <T extends object>(sql: string, args: unknown[] = []): Promise<T> => {
    const row = (await q<T>(sql, args))[0];
    if (row === undefined) throw new Error('no row');
    return row;
  };

  /** A copy of the base posting (its own job), optionally a later copy of another role. */
  const job = async (duplicateOf: string | null = null) =>
    (
      await one<{ id: string }>(
        `INSERT INTO jobs (title, company_id, board_id, external_id, canonical_url, terms_flags, form_schema_id, duplicate_of)
         SELECT title, company_id, board_id, $1, canonical_url, terms_flags, form_schema_id, $3
           FROM jobs WHERE id = $2 RETURNING id`,
        [`ext-${randomUUID()}`, baseJob, duplicateOf],
      )
    ).id;

  /** An application walked to auto_ready through the state machine, with a served bundle. */
  const make = async (
    over: {
      reserver?: 'user' | 'placer';
      profile?: string;
      score?: number;
      jobId?: string;
    } = {},
  ): Promise<Made> => {
    const jobId = over.jobId ?? (await job());
    const profile = over.profile ?? profileId;
    const match = await one<{ id: string }>(
      "INSERT INTO matches (user_id, profile_id, job_id, score, lane, policy_version, status) VALUES ($1, $2, $3, $4, 'auto', 'lane-v2', 'new') RETURNING id",
      [A, profile, jobId, over.score ?? 90],
    );
    const { id: appId } = await one<{ id: string }>(
      "INSERT INTO applications (user_id, state, lane, ats, job_id, profile_id, match_id) VALUES ($1, 'matched', 'auto', 'greenhouse', $2, $3, $4) RETURNING id",
      [A, jobId, profile, match.id],
    );
    await data.withUserTx(A, async (tx) => {
      const placer = over.reserver === 'placer';
      await applyTransition(tx, {
        applicationId: appId,
        event: 'queue',
        actor: placer ? 'worker:placer' : `user:${A}`,
        reason: placer ? 'lane_policy' : 'user_action',
        trace: testTraceOrigin(),
      });
      for (const event of ['start_draft', 'draft_ready', 'route_to_lane'] as const)
        await applyTransition(tx, {
          applicationId: appId,
          event,
          actor: 'system',
          trace: testTraceOrigin(),
        });
      await saveApplicationAnswer(tx, {
        trace: testTraceOrigin(),
        userId: A,
        applicationId: appId,
        fieldSignature: 'gh:email',
        intentKey: 'email',
        decision: 'stored',
        status: 'ready',
        answerRef: 'account:email',
        value: null,
        factIds: [],
        validatorReport: { source: 'account' },
        promptVersion: null,
      });
    });
    const fact = await one<{ id: string }>(
      "INSERT INTO experience_facts (user_id, text) VALUES ($1, 'Built things') RETURNING id",
      [A],
    );
    await q(
      "INSERT INTO application_drafts (user_id, application_id, resume, cited_fact_ids) VALUES ($1, $2, '{}'::jsonb, ARRAY[$3]::uuid[])",
      [A, appId, fact.id],
    );
    const made = { appId, jobId, token: await attempt(appId) };
    expect((await post('bundle', made.token)).statusCode).toBe(200);
    return made;
  };
  const attempt = async (appId: string) => {
    const token = newAttemptToken(A);
    await worker.withSystemTx(
      { scope: 'workflow_step', userId: A, reason: 'test', trace: testTraceOrigin() },
      (tx) => issueAttempt(tx, { userId: A, applicationId: appId, targetHost: HOST, token }),
    );
    return token.token;
  };

  const grant = (over: Partial<SendScope> = {}) =>
    data.withUserTx(A, (tx) =>
      writeGrant(tx, A, {
        approvalId: randomUUID(),
        textVersion: SEND_APPROVAL_VERSION,
        scope: {
          profileIds: [profileId, secondProfile],
          dailyLimit: 20,
          minFit: 50,
          excludedCompanyIds: [],
          answerGroups: ['contact'],
          ...over,
        },
        client: 'web',
        at: new Date(),
      }),
    );
  /** Sends already past their click today: the next one is at the limit when it equals the limit. */
  const sentToday = async () => {
    const sql =
      "SELECT count(*) AS n FROM application_events WHERE event = 'start_submit' AND created_at >= date_trunc('day', now() AT TIME ZONE 'UTC')";
    return Number((await one<{ n: string }>(sql)).n);
  };

  const post = (path: string, token: string) =>
    app.inject({
      method: 'POST',
      url: `/v1/internal/auto-attempt/${path}`,
      headers: { authorization: `Attempt ${token}` },
      // The click request names the kind of check on the page (T-1022); these pages have none.
      payload: path === 'submit-intent' ? { checkClass: 'none' } : {},
    });
  const click = async (m: Made) =>
    (await post('submit-intent', m.token)).json<{ allowed: boolean; reason?: string }>();
  const head = (id: string) =>
    one<{ state: string; lane: string; waiting: boolean; send_after: Date | null; why: string[] }>(
      'SELECT state, lane, coalesce(send_after > now(), false) AS waiting, send_after, placement_reasons AS why FROM applications WHERE id = $1',
      [id],
    );
  const lastEvent = (id: string) =>
    one<{ event: string; reason: string | null; actor: string }>(
      'SELECT event, reason, actor FROM application_events WHERE application_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1',
      [id],
    );
  const SYSTEM = 'worker:auto_runner';

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app');
    worker = await loginDataAccess(tdb, 'worker');
    await q("INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'w_a', 'a@x.test')", [A]);
    // T-998: the gate refuses every automatic send until the person has said who they work for now.
    await q("INSERT INTO employer_answers (user_id, kind) VALUES ($1, 'none')", [A]);
    await q(
      "INSERT INTO question_intents (key, version, label, risk_class, sensitivity, answer_type) VALUES ('email', 1, 'email', 'safe', 'S2', 'email')",
    );
    company = (
      await one<{ id: string }>(
        "INSERT INTO companies (name, normalized_name) VALUES ('Acme', 'acme') RETURNING id",
      )
    ).id;
    const board = await one<{ id: string }>(
      "INSERT INTO company_boards (company_id, ats, slug, confirmed_via) VALUES ($1, 'greenhouse', 'acme', 'import') RETURNING id",
      [company],
    );
    baseJob = (
      await one<{ id: string }>(
        "INSERT INTO jobs (title, company_id, board_id, external_id, canonical_url, terms_flags) VALUES ('Engineer', $1, $2, '123', $3, $4::jsonb) RETURNING id",
        [company, board.id, JOB_URL, JSON.stringify(TEST_TERMS_FLAGS)],
      )
    ).id;
    await worker.withSystemTx(
      { scope: 'application_runner', userId: A, reason: 'test', trace: testTraceOrigin() },
      (tx) =>
        recordFormSchema(tx, {
          jobId: baseJob,
          ats: 'greenhouse',
          signature: 'form:test',
          source: 'api',
          schema: EMAIL_ONLY_FORM,
        }),
    );
    const profile = (name: string, cap: number) =>
      one<{ id: string }>(
        "INSERT INTO profiles (user_id, name, is_default, autonomy, daily_cap, weekly_cap, fit_threshold) VALUES ($1, $2, $3, 'auto', $4, 100, 50) RETURNING id",
        [A, name, name === 'main', cap],
      );
    profileId = (await profile('main', 20)).id;
    secondProfile = (await profile('second', 20)).id;
    await grant();
    const db: Database = {
      withUserTx: (u, fn) => data.withUserTx(u, (tx) => fn(tx)),
      ping: () => Promise.resolve(),
    };
    const autoAttempt = createAutoAttemptService({
      db,
      keys: { get: () => Promise.resolve(key) },
      adapters: [greenhouse],
      readFile: () => Promise.resolve(null),
      autoAvailable: () => Promise.reject(new Error('a live target never reads auto_runner')),
      sendRouteAllows: () => Promise.resolve({ allowed: true, passiveChecks: false }),
      autoKilled: () => Promise.resolve(false),
    });
    installTestTracer();
    app = await buildApp(testDeps({ db, autoAttempt }));
  });

  afterAll(async () => {
    await app.close();
    await data.close();
    await worker.close();
    await tdb.drop();
  });

  // Runs first: no reading of the site's terms is confirmed yet in this database.
  it('T-956 AC 1: a site whose terms nobody has confirmed gets one click, then sends once they are', async () => {
    const before = await make();
    expect(await click(before)).toEqual({ allowed: false, reason: 'lane_not_auto' });
    expect(await head(before.appId)).toMatchObject({ lane: 'one_tap', why: ['terms_need_person'] });
    expect(await lastEvent(before.appId)).toEqual({
      event: 'demote_lane',
      reason: 'lane_policy',
      actor: SYSTEM,
    });
    await confirmTermsForTest(tdb, 'greenhouse');
    const after = await make();
    expect(await click(after)).toEqual({ allowed: true, policyVersion: 'lane-v2' });
    expect((await head(after.appId)).state).toBe('submitting');
  });

  it('T-956 AC 2: a closed job, an unsafe posting and an excluded company are skipped with their reason, never sent', async () => {
    const closed = await make();
    await q('UPDATE jobs SET closed_at = now() WHERE id = $1', [closed.jobId]);
    expect(await click(closed)).toEqual({ allowed: false, reason: 'lane_not_auto' });
    expect(await lastEvent(closed.appId)).toEqual({
      event: 'skip',
      reason: 'job_closed',
      actor: SYSTEM,
    });

    const unsafe = await make();
    await q(
      'INSERT INTO posting_report_flags (job_id, report_count, flagged_at) VALUES ($1, 3, now())',
      [unsafe.jobId],
    );
    await click(unsafe);
    expect(await lastEvent(unsafe.appId)).toMatchObject({ event: 'skip', reason: 'scam_flag' });

    const excluded = await make({ profile: secondProfile });
    await q(
      'INSERT INTO profile_preferences (user_id, profile_id, excluded_company_ids) VALUES ($1, $2, ARRAY[$3]::uuid[])',
      [A, secondProfile, company],
    );
    await click(excluded);
    await q('DELETE FROM profile_preferences WHERE profile_id = $1', [secondProfile]);
    expect(await lastEvent(excluded.appId)).toMatchObject({
      event: 'skip',
      reason: 'company_excluded',
    });
    for (const m of [closed, unsafe, excluded]) expect((await head(m.appId)).state).toBe('skipped');
  });

  it('T-956 condition 6: a weak fit skips what the placer reserved and never what the person reserved', async () => {
    const placed = await make({ reserver: 'placer', score: 40 });
    await click(placed);
    expect(await lastEvent(placed.appId)).toEqual({
      event: 'skip',
      reason: 'weak_match',
      actor: SYSTEM,
    });
    // The person's own choice is outside what they approved (fit under 50): a click, not a skip.
    const own = await make({ reserver: 'user', score: 40 });
    expect(await click(own)).toEqual({ allowed: false, reason: 'approval_not_covered' });
    expect(await head(own.appId)).toMatchObject({ lane: 'one_tap', why: ['not_in_approval'] });
  });

  it('T-956 AC 3: at today’s limit the send waits until tomorrow, and nothing goes out before then', async () => {
    await grant({ dailyLimit: (await sentToday()) + 1 });
    const first = await make();
    const second = await make();
    expect((await click(first)).allowed).toBe(true);
    expect(await click(second)).toEqual({ allowed: false, reason: 'approval_not_covered' });
    const waiting = await head(second.appId);
    expect(waiting).toMatchObject({ state: 'auto_ready', lane: 'auto', waiting: true });
    const midnight = new Date();
    midnight.setUTCHours(24, 0, 0, 0);
    expect(waiting.send_after?.toISOString()).toBe(midnight.toISOString());
    expect(await lastEvent(second.appId)).toEqual({
      event: 'defer_send',
      reason: 'daily_limit',
      actor: SYSTEM,
    });
    // Conditions on #785: a new attempt for the waiting application is served nothing and clicks
    // nothing, even with the limit lifted, and the wait is not moved or recorded again.
    await grant({ dailyLimit: 20 });
    expect(await click(second)).toEqual({ allowed: false, reason: 'not_ready' });
    // The runner reports the refusal, which ends its attempt; a later attempt gets no bundle.
    const report = await app.inject({
      method: 'POST',
      url: '/v1/internal/auto-attempt/result',
      headers: { authorization: `Attempt ${second.token}` },
      payload: {
        outcome: 'refused',
        challenge: null,
        endHost: HOST,
        filled: 1,
        needsYou: 0,
        issues: 0,
      },
    });
    expect(report.statusCode, report.body).toBe(200);
    const bundle = await post('bundle', await attempt(second.appId));
    expect(bundle.statusCode).toBe(409);
    expect(bundle.body).toContain('not_ready');
    expect(await head(second.appId)).toEqual(waiting);
    expect(
      await q(
        "SELECT 1 FROM application_events WHERE application_id = $1 AND event = 'defer_send'",
        [second.appId],
      ),
    ).toHaveLength(1);
    expect(
      await q(
        "SELECT 1 FROM application_events WHERE application_id = $1 AND event = 'start_submit'",
        [second.appId],
      ),
    ).toHaveLength(0);
  });

  it('T-956 AC 3: two sends at the limit minus one on two profiles: exactly one goes out, the other waits', async () => {
    await grant({ dailyLimit: (await sentToday()) + 1 });
    const a = await make({ profile: profileId });
    const b = await make({ profile: secondProfile });
    const answers = await Promise.all([click(a), click(b)]);
    await grant({ dailyLimit: 20 });
    expect(answers.filter((r) => r.allowed)).toHaveLength(1);
    const states = [await head(a.appId), await head(b.appId)];
    expect(states.map((s) => s.state).sort()).toEqual(['auto_ready', 'submitting']);
    expect(states.filter((s) => s.waiting)).toHaveLength(1);
  });

  it('T-956 condition 4: two copies of one role clicked at once: one is sent, the other is skipped as already applied', async () => {
    const original = await make();
    const copy = await make({ jobId: await job(original.jobId) });
    const answers = await Promise.all([click(original), click(copy)]);
    expect(answers.filter((r) => r.allowed)).toHaveLength(1);
    const [sent, skipped] = answers[0].allowed ? [original, copy] : [copy, original];
    expect((await head(sent.appId)).state).toBe('submitting');
    expect((await head(skipped.appId)).state).toBe('skipped');
    expect(await lastEvent(skipped.appId)).toEqual({
      event: 'skip',
      reason: 'duplicate_applied',
      actor: SYSTEM,
    });
  });

  it('T-955 D10: the click takes the approval row before the application row', async () => {
    const m = await make();
    const holder = await tdb.pool.connect();
    const probe = await tdb.pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM send_approvals WHERE user_id = $1 FOR UPDATE', [A]);
      const pending = click(m);
      // The click now waits for the approval row. It must not hold the application row meanwhile.
      await expect
        .poll(
          async () =>
            (
              await probe.query(
                "SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ILIKE '%send_approvals%' AND pid <> pg_backend_pid()",
              )
            ).rowCount,
          { timeout: 10_000 },
        )
        .toBeGreaterThan(0);
      await probe.query('BEGIN');
      await probe.query('SELECT 1 FROM applications WHERE id = $1 FOR UPDATE NOWAIT', [m.appId]);
      await probe.query('ROLLBACK');
      await holder.query('COMMIT');
      expect((await pending).allowed).toBe(true);
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      holder.release();
      probe.release();
    }
  });

  describe('T-1010: the daily limit counts what the person sends themselves', () => {
    /** Today's places taken, by the item's rule: sent today by any way, or an automatic send past its click. */
    const taken = async () =>
      (
        await one<{ n: number }>(
          `SELECT count(*)::int AS n FROM applications a
            WHERE a.user_id = $1
              AND (a.submitted_at >= date_trunc('day', now() AT TIME ZONE 'UTC')
                   OR EXISTS (SELECT 1 FROM application_events e
                               WHERE e.application_id = a.id AND e.event = 'start_submit'
                                 AND e.approval_id IS NOT NULL
                                 AND e.created_at >= date_trunc('day', now() AT TIME ZONE 'UTC')))`,
          [A],
        )
      ).n;
    /** The person sends one themselves: by one press in the app, or on the employer's page. */
    const ownSend = async (way: 'one_press' | 'by_hand' | 'seen_by_extension') => {
      const id = await seedApplication(tdb.pool, {
        userId: A,
        state: way === 'one_press' ? 'approved' : 'awaiting_review',
        profileId,
      });
      await insertTestSnapshot(tdb.pool, A, id);
      const steps =
        way === 'one_press'
          ? ([{ event: 'start_submit' }, { event: 'submit_succeeded' }] as const)
          : ([
              {
                event: 'mark_submitted_manually',
                ...(way === 'seen_by_extension' ? { reason: 'extension_observed' as const } : {}),
              },
            ] as const);
      for (const step of steps)
        await data.withUserTx(A, (tx) =>
          applyTransition(tx, {
            applicationId: id,
            actor: `user:${A}`,
            trace: testTraceOrigin(),
            ...step,
          }),
        );
      return (await head(id)).state;
    };
    const WAITS = { allowed: false, reason: 'approval_not_covered' };
    const waitsForTheLimit = async (m: Made) => {
      expect(await head(m.appId)).toMatchObject({ state: 'auto_ready', waiting: true });
      expect(await lastEvent(m.appId)).toEqual({
        event: 'defer_send',
        reason: 'daily_limit',
        actor: SYSTEM,
      });
    };

    it('T-1010 AC 1: with a limit of 5 and 3 sent by the person, two go out automatically and the third waits', async () => {
      // "5" above what this file's earlier tests used today: the limit leaves exactly five places.
      await grant({ dailyLimit: (await taken()) + 5 });
      await ownSend('by_hand');
      await ownSend('seen_by_extension');
      await ownSend('one_press');
      const [first, second, third] = [await make(), await make(), await make()];
      expect((await click(first)).allowed).toBe(true);
      expect((await click(second)).allowed).toBe(true);
      expect(await click(third)).toEqual(WAITS);
      await waitsForTheLimit(third);
    });

    it('T-1010 AC 4: two automatic sends at once cannot both take the last place the person left', async () => {
      await grant({ dailyLimit: (await taken()) + 2 });
      await ownSend('by_hand');
      const a = await make({ profile: profileId });
      const b = await make({ profile: secondProfile });
      // Two connections: each click is its own transaction, and both wait on the approval row.
      const answers = await Promise.all([click(a), click(b)]);
      expect(answers.filter((r) => r.allowed)).toHaveLength(1);
      const [, waiting] = answers[0].allowed ? [a, b] : [b, a];
      await waitsForTheLimit(waiting);
    });

    it('T-1010 AC 3: with the limit used up, the person’s own sends still go through, and automatic ones wait', async () => {
      const limit = await taken();
      await grant({ dailyLimit: limit });
      expect(await ownSend('one_press')).toBe('submitted');
      expect(await ownSend('by_hand')).toBe('submitted');
      expect(await ownSend('seen_by_extension')).toBe('submitted');
      expect(await taken()).toBe(limit + 3);
      const automatic = await make();
      expect(await click(automatic)).toEqual(WAITS);
      await waitsForTheLimit(automatic);
      await grant({ dailyLimit: 20 });
    });
  });
});
