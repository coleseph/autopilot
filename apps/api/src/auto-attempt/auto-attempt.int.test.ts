/**
 * T-409 attempt API against real Postgres 16: the one-time token is the only credential, the
 * bundle is served once, and the click gate re-checks the kill switch, the lane and the preflight
 * before it moves the application to `submitting`. Skipped when DATABASE_URL is unset.
 */
/* eslint-disable max-lines -- one Postgres fixture and one setup shared by every attempt API case, the T-1022 table included; a split would copy it */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { greenhouse } from '@autopilot/ats-adapters';
import { FillPlanSchema, type FormSchema } from '@autopilot/ats-core';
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
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { testDeps } from '../../test/helpers';
import { confirmTermsForTest } from '../../test/terms';
import { buildApp } from '../app';
import type { Database } from '../deps';
import { createAutoAttemptService } from './service';
import { SEND_APPROVAL_VERSION, type SendScope } from '@autopilot/contracts';

const A = randomUUID();
const B = randomUUID();
const JOB_URL = 'https://boards.greenhouse.io/acme/jobs/123';
const HOST = 'boards.greenhouse.io';

const SCHEMA: FormSchema = {
  version: 1,
  ats: 'greenhouse',
  source: 'api',
  fields: [
    {
      key: 'email',
      signature: 'gh:email',
      label: 'Email',
      family: 'text',
      answerType: 'email',
      options: [],
      required: true,
      section: 'standard',
      sensitivity: 'S1',
      knownIntent: 'email',
    },
  ],
};

describe.skipIf(DATABASE_URL === undefined)('T-409 attempt API (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  // The form-schema write is the application runner's (a worker scope), never the API login's.
  let worker: DataAccessHandle;
  let app: FastifyInstance;
  let jobId = '';
  let profileId = '';
  let matchId = '';
  const state = {
    killed: false,
    killThrows: false,
    available: true,
    routeThrows: false,
    /** What the T-959 row answers for invisible checks (T-1022); anything a store might hold. */
    passive: false as unknown,
  };
  const key = new UserKey(A, 1, randomBytes(32));
  /** Every user id the service asked the key store (so KMS) for. */
  const keyCalls: string[] = [];

  const q = async <T extends object>(sql: string, args: unknown[] = []): Promise<T[]> =>
    (await tdb.pool.query<T>(sql, args)).rows;

  /** An application walked to auto_ready through the state machine, plus an issued attempt. */
  const setup = async (user = A) => {
    // One job per application: an earlier send to the same job would make this one a duplicate (D12).
    const ownJob =
      (
        await q<{ id: string }>(
          `INSERT INTO jobs (title, company_id, board_id, external_id, canonical_url, terms_flags, form_schema_id)
           SELECT title, company_id, board_id, $1, canonical_url, terms_flags, form_schema_id FROM jobs WHERE id = $2
           RETURNING id`,
          [`ext-${randomUUID()}`, jobId],
        )
      )[0]?.id ?? '';
    const appId =
      (
        await q<{ id: string }>(
          "INSERT INTO applications (user_id, state, lane, ats, job_id, profile_id, match_id) VALUES ($1, 'queued', 'auto', 'greenhouse', $2, $3, $4) RETURNING id",
          [user, ownJob, profileId, matchId],
        )
      )[0]?.id ?? '';
    await data.withUserTx(user, async (tx) => {
      for (const event of ['start_draft', 'draft_ready', 'route_to_lane'] as const) {
        await applyTransition(tx, {
          applicationId: appId,
          event,
          actor: 'system',
          trace: testTraceOrigin(),
        });
      }
      await saveApplicationAnswer(tx, {
        trace: testTraceOrigin(),
        userId: user,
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
    // The draft passed the provenance validator: it cites a fact that has not changed since (T-955 D12).
    const fact = (
      await q<{ id: string }>(
        "INSERT INTO experience_facts (user_id, text) VALUES ($1, 'Built things') RETURNING id",
        [user],
      )
    )[0]?.id;
    await q(
      "INSERT INTO application_drafts (user_id, application_id, resume, cited_fact_ids) VALUES ($1, $2, '{}'::jsonb, ARRAY[$3]::uuid[])",
      [user, appId, fact],
    );
    const token = newAttemptToken(user);
    await worker.withSystemTx(
      { scope: 'workflow_step', userId: user, reason: 'test', trace: testTraceOrigin() },
      (tx) => issueAttempt(tx, { userId: user, applicationId: appId, targetHost: HOST, token }),
    );
    return { appId, token: token.token, attemptId: token.attemptId };
  };

  /** The person's one approval (T-955): the profile, five a day, fit 50 or more, contact answers only. */
  const scope = (over: Partial<SendScope> = {}): SendScope => ({
    profileIds: [profileId],
    dailyLimit: 5,
    minFit: 50,
    excludedCompanyIds: [],
    answerGroups: ['contact'],
    ...over,
  });
  const grant = (over: Partial<SendScope> = {}, version = SEND_APPROVAL_VERSION) =>
    data.withUserTx(A, (tx) =>
      writeGrant(tx, A, {
        approvalId: randomUUID(),
        textVersion: version,
        scope: scope(over),
        client: 'web',
        at: new Date(),
      }),
    );

  const post = (path: string, token: string | null, body: object = {}) =>
    app.inject({
      method: 'POST',
      url: `/v1/internal/auto-attempt/${path}`,
      headers: token === null ? {} : { authorization: `Attempt ${token}` },
      // The click request names the kind of check on the page (T-1022); these pages have none.
      payload:
        path === 'submit-intent' && Object.keys(body).length === 0 ? { checkClass: 'none' } : body,
    });
  const stateOf = async (id: string) =>
    (await q<{ state: string }>('SELECT state FROM applications WHERE id = $1', [id]))[0]?.state;
  const attemptState = async (id: string) =>
    (await q<{ state: string }>('SELECT state FROM auto_attempts WHERE id = $1', [id]))[0]?.state;
  const RESULT = {
    outcome: 'submitted',
    challenge: null,
    endHost: HOST,
    filled: 3,
    needsYou: 0,
    issues: 0,
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    // T-956: without a confirmed reading of the site's terms every send is one click.
    await confirmTermsForTest(tdb, 'greenhouse');
    const url = new URL(DATABASE_URL ?? '');
    url.pathname = `/${tdb.name}`;
    data = await loginDataAccess(tdb, 'app');
    worker = await loginDataAccess(tdb, 'worker');
    for (const [id, n] of [
      [A, 'a'],
      [B, 'b'],
    ] as const) {
      await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${n}`,
        `${n}@x.test`,
      ]);
      // T-998: the gate refuses every automatic send until the person has said who they work for now.
      await q("INSERT INTO employer_answers (user_id, kind) VALUES ($1, 'none')", [id]);
    }
    await q(
      "INSERT INTO question_intents (key, version, label, risk_class, sensitivity, answer_type) VALUES ('email', 1, 'email', 'safe', 'S2', 'email')",
    );
    const company = (
      await q<{ id: string }>(
        "INSERT INTO companies (name, normalized_name) VALUES ('Acme', 'acme') RETURNING id",
      )
    )[0]?.id;
    const board = (
      await q<{ id: string }>(
        "INSERT INTO company_boards (company_id, ats, slug, confirmed_via) VALUES ($1, 'greenhouse', 'acme', 'import') RETURNING id",
        [company],
      )
    )[0]?.id;
    jobId =
      (
        await q<{ id: string }>(
          "INSERT INTO jobs (title, company_id, board_id, external_id, canonical_url, terms_flags) VALUES ('Engineer', $1, $2, '123', $3, $4::jsonb) RETURNING id",
          [company, board, JOB_URL, JSON.stringify(TEST_TERMS_FLAGS)],
        )
      )[0]?.id ?? '';
    await worker.withSystemTx(
      { scope: 'application_runner', userId: A, reason: 'test', trace: testTraceOrigin() },
      (tx) =>
        recordFormSchema(tx, {
          jobId,
          ats: 'greenhouse',
          signature: 'form:test',
          source: 'api',
          schema: SCHEMA,
        }),
    );
    profileId =
      (
        await q<{ id: string }>(
          "INSERT INTO profiles (user_id, name, is_default, autonomy, daily_cap, weekly_cap, fit_threshold) VALUES ($1, 'main', true, 'auto', 5, 25, 50) RETURNING id",
          [A],
        )
      )[0]?.id ?? '';
    matchId =
      (
        await q<{ id: string }>(
          "INSERT INTO matches (user_id, profile_id, job_id, score, lane, policy_version, status) VALUES ($1, $2, $3, 90, 'auto', 'lane-v1', 'new') RETURNING id",
          [A, profileId, jobId],
        )
      )[0]?.id ?? '';

    await grant();
    const db: Database = {
      withUserTx: (u, fn) => data.withUserTx(u, (tx) => fn(tx)),
      ping: () => Promise.resolve(),
    };
    const autoAttempt = createAutoAttemptService({
      db,
      keys: {
        get: (userId) => {
          keyCalls.push(userId);
          return Promise.resolve(key);
        },
      },
      adapters: [greenhouse],
      readFile: () => Promise.resolve(null),
      // The live target reads the T-959 route; `auto_runner` gates loopback fixtures only.
      autoAvailable: () => Promise.reject(new Error('a live target never reads auto_runner')),
      sendRouteAllows: () =>
        state.routeThrows
          ? Promise.reject(new Error('route unreadable'))
          : Promise.resolve({ allowed: state.available, passiveChecks: state.passive as boolean }),
      autoKilled: () =>
        state.killThrows ? Promise.reject(new Error('db down')) : Promise.resolve(state.killed),
    });
    app = await buildApp(testDeps({ db, autoAttempt }));
  });

  afterAll(async () => {
    await app.close();
    await data.close();
    await worker.close();
    await tdb.drop();
  });

  it('answers 401 to a missing, malformed or unknown token, all the same', async () => {
    const { token } = await setup();
    const forged = token.slice(0, -2) + (token.endsWith('AA') ? 'BB' : 'AA');
    for (const t of [null, 'junk', forged]) {
      const res = await post('bundle', t);
      expect(res.statusCode).toBe(401);
    }
    const noScheme = await app.inject({
      method: 'POST',
      url: '/v1/internal/auto-attempt/bundle',
      headers: { authorization: `Bearer ${token}` },
      payload: {},
    });
    expect(noScheme.statusCode).toBe(401);
  });

  it('never asks KMS for a user key on the strength of an unverified token (CO-19, TM-KEY-02)', async () => {
    // The token carries a user id as a claim only. Anyone can write `<victim>.<uuid>.<43 chars>`;
    // before it is checked against the attempt row, no key for that user may be requested.
    const forged = (user: string) =>
      `${user}.${randomUUID()}.${randomBytes(32).toString('base64url')}`;
    keyCalls.length = 0;
    for (const path of ['bundle', 'submit-intent']) {
      expect((await post(path, forged(B))).statusCode).toBe(401);
    }
    expect((await post('result', forged(B), RESULT)).statusCode).toBe(401);
    expect(keyCalls).toEqual([]);
    // A real token for a real attempt that is in the wrong state is refused the same way.
    const { token } = await setup();
    expect((await post('submit-intent', token)).statusCode).toBe(401);
    expect((await post('result', token, RESULT)).statusCode).toBe(401);
    expect(keyCalls).toEqual([]);
    // A genuine token still gets exactly its own user's key, and only after it checked out.
    await post('bundle', token);
    await post('submit-intent', token);
    await post('result', token, RESULT);
    expect(new Set(keyCalls)).toEqual(new Set([A]));
    keyCalls.length = 0;
  });

  it('serves the bundle once, with the plan values and no cache', async () => {
    const { token, attemptId } = await setup();
    const res = await post('bundle', token);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.json<{ plan: unknown; targetHost: string; applyUrl: string; ats: string }>();
    expect(body).toMatchObject({ targetHost: HOST, applyUrl: JOB_URL, ats: 'greenhouse' });
    expect(FillPlanSchema.parse(body.plan).ops).toEqual([
      expect.objectContaining({ signature: 'gh:email', kind: 'type', value: 'a@x.test' }),
    ]);
    expect(await attemptState(attemptId)).toBe('bundle_served');
    expect((await post('bundle', token)).statusCode).toBe(401);
  });

  it('refuses the bundle when Auto is off or killed, and fails closed when the switch is unreadable', async () => {
    for (const set of [
      () => (state.available = false),
      () => (state.killed = true),
      () => (state.killThrows = true),
      () => (state.routeThrows = true),
    ]) {
      Object.assign(state, {
        killed: false,
        killThrows: false,
        available: true,
        routeThrows: false,
      });
      set();
      const { token, attemptId } = await setup();
      expect((await post('bundle', token)).statusCode).toBe(409);
      // The refusal is recorded on the attempt so the workflow can say why.
      const row = await q<{ state: string; result: { outcome: string; reasons: string[] } }>(
        'SELECT state, result FROM auto_attempts WHERE id = $1',
        [attemptId],
      );
      expect(row[0]?.state).toBe('settled');
      expect(row[0]?.result.outcome).toBe('refused');
      expect(row[0]?.result.reasons).toHaveLength(1);
    }
    Object.assign(state, { killed: false, killThrows: false, available: true, routeThrows: false });
  });

  it('needs a served bundle before the click gate', async () => {
    const { token } = await setup();
    expect((await post('submit-intent', token)).statusCode).toBe(401);
  });

  it('allows the click once: submit_intent, then submitting through the state machine', async () => {
    const { appId, token, attemptId } = await setup();
    await post('bundle', token);
    const res = await post('submit-intent', token);
    expect(res.json()).toEqual({ allowed: true, policyVersion: 'lane-v2' });
    expect(await stateOf(appId)).toBe('submitting');
    expect(await attemptState(attemptId)).toBe('submit_intent');
    expect((await post('submit-intent', token)).statusCode).toBe(401);
    const events = await q<{ event: string; actor: string }>(
      "SELECT event, actor FROM application_events WHERE application_id = $1 AND event = 'start_submit'",
      [appId],
    );
    expect(events).toEqual([{ event: 'start_submit', actor: 'worker:auto_runner' }]);
  });

  it('refuses the click when the kill switch is on or unreadable, changing nothing', async () => {
    for (const set of [() => (state.killed = true), () => (state.killThrows = true)]) {
      Object.assign(state, {
        killed: false,
        killThrows: false,
        available: true,
        routeThrows: false,
      });
      const { appId, token, attemptId } = await setup();
      await post('bundle', token);
      set();
      const res = await post('submit-intent', token);
      expect(res.json()).toEqual({ allowed: false, reason: 'kill_switch' });
      expect(await stateOf(appId)).toBe('auto_ready');
      expect(await attemptState(attemptId)).toBe('bundle_served');
    }
    Object.assign(state, { killed: false, killThrows: false, available: true, routeThrows: false });
  });

  it('T-959: re-reads the route at the click and fails closed when it is unreadable', async () => {
    const { appId, token } = await setup();
    await post('bundle', token);
    state.routeThrows = true;
    const res = await post('submit-intent', token);
    state.routeThrows = false;
    expect(res.json()).toEqual({ allowed: false, reason: 'lane_not_auto' });
    // T-956: a send that may not go out automatically goes to the person's review in the same step.
    expect(await stateOf(appId)).toBe('awaiting_review');
  });

  it('re-runs the lane policy at the click: Auto turned off since the bundle', async () => {
    const { appId, token } = await setup();
    await post('bundle', token);
    state.available = false;
    const res = await post('submit-intent', token);
    state.available = true;
    expect(res.json()).toEqual({ allowed: false, reason: 'lane_not_auto' });
    expect(await stateOf(appId)).toBe('awaiting_review');
    expect(
      await q(
        "SELECT event, reason, actor FROM application_events WHERE application_id = $1 AND event = 'demote_lane'",
        [appId],
      ),
    ).toEqual([{ event: 'demote_lane', reason: 'lane_policy', actor: 'worker:auto_runner' }]);
  });

  it('T-894 AC 3: re-reads the board at the click: a board that lost its confirmation is never sent automatically', async () => {
    const { appId, token } = await setup();
    await post('bundle', token);
    await q('UPDATE company_boards SET confirmed_via = NULL');
    const res = await post('submit-intent', token);
    await q("UPDATE company_boards SET confirmed_via = 'import'");
    expect(res.json()).toEqual({ allowed: false, reason: 'lane_not_auto' });
    expect(await stateOf(appId)).toBe('awaiting_review');
  });

  it('refuses the click once the user has moved the application on', async () => {
    const { appId, token } = await setup();
    await post('bundle', token);
    await data.withUserTx(A, (tx) =>
      applyTransition(tx, {
        applicationId: appId,
        event: 'withdraw',
        actor: `user:${A}`,
        trace: testTraceOrigin(),
      }),
    );
    const res = await post('submit-intent', token);
    expect(res.json()).toEqual({ allowed: false, reason: 'not_ready' });
  });

  it('settles with a closed-shape result, once', async () => {
    const { token, attemptId } = await setup();
    await post('bundle', token);
    const aborted = { ...RESULT, outcome: 'aborted' };
    expect((await post('result', token, aborted)).statusCode).toBe(200);
    expect(await attemptState(attemptId)).toBe('settled');
    expect((await post('result', token, aborted)).statusCode).toBe(401);
    const stored = await q<{ result: object }>('SELECT result FROM auto_attempts WHERE id = $1', [
      attemptId,
    ]);
    expect(stored[0]?.result).toEqual(aborted);
  });

  it('records a submit: snapshot, submit_succeeded, audit event and a trace row', async () => {
    const { appId, token, attemptId } = await setup();
    await post('bundle', token);
    await post('submit-intent', token);
    const res = await post('result', token, RESULT);
    expect(res.statusCode).toBe(200);
    expect(await stateOf(appId)).toBe('submitted');
    expect(await attemptState(attemptId)).toBe('settled');
    const snaps = await q('SELECT 1 FROM application_snapshots WHERE application_id = $1', [appId]);
    expect(snaps).toHaveLength(1);
    const audit = await q<{ action: string; actor: string }>(
      "SELECT action, actor FROM audit_events WHERE target_id = $1 AND action = 'application.submit.auto'",
      [appId],
    );
    expect(audit).toEqual([{ action: 'application.submit.auto', actor: 'system:auto_runner' }]);
    const traces = await q<{ runtime: string; outcome: string; challenge_detected: boolean }>(
      'SELECT runtime, outcome, challenge_detected FROM attempt_traces WHERE application_id = $1',
      [appId],
    );
    expect(traces).toEqual([
      { runtime: 'runner', outcome: 'submitted', challenge_detected: false },
    ]);
  });

  it('T-1014: the plain address goes along as the second one, and a used one is on record', async () => {
    const { appId, token } = await setup();
    await q('UPDATE application_answers SET answer_ref = $2 WHERE application_id = $1', [
      appId,
      `jobs_email:${profileId}`,
    ]);
    const body = (await post('bundle', token)).json<{ plan: unknown; fallbacks: unknown }>();
    expect(FillPlanSchema.parse(body.plan).ops).toMatchObject([{ value: 'a+jobs@x.test' }]);
    expect(body.fallbacks).toEqual([{ signature: 'gh:email', value: 'a@x.test' }]);
    await post('submit-intent', token);
    const res = await post('result', token, { ...RESULT, plainAddressUsed: true });
    expect(res.statusCode).toBe(200);
    expect(await stateOf(appId)).toBe('submitted');
    expect(
      await q('SELECT answer_ref FROM application_answers WHERE application_id = $1', [appId]),
    ).toEqual([{ answer_ref: 'account:email' }]);
    expect(await q('SELECT way, domain FROM mail_address_refusals')).toEqual([
      { way: 'forwarding', domain: '' },
    ]);
  });

  it('T-1014: a send that did not go through notes no refusal, and a plain form gets no second address', async () => {
    const plain = await setup();
    expect((await post('bundle', plain.token)).json()).not.toHaveProperty('fallbacks');
    const { appId, token } = await setup();
    await q('UPDATE application_answers SET answer_ref = $2 WHERE application_id = $1', [
      appId,
      `jobs_email:${profileId}`,
    ]);
    await q('DELETE FROM mail_address_refusals');
    await post('bundle', token);
    await post('result', token, { ...RESULT, outcome: 'aborted', plainAddressUsed: true });
    expect(await q('SELECT 1 FROM mail_address_refusals')).toEqual([]);
    expect(
      await q('SELECT answer_ref FROM application_answers WHERE application_id = $1', [appId]),
    ).toEqual([{ answer_ref: `jobs_email:${profileId}` }]);
  });

  it('does not believe a submit that never passed the click gate', async () => {
    const { appId, token, attemptId } = await setup();
    await post('bundle', token);
    expect((await post('result', token, RESULT)).statusCode).toBe(200);
    expect(await stateOf(appId)).toBe('auto_ready');
    const row = await q<{ result: { outcome: string; reasons: string[] } }>(
      'SELECT result FROM auto_attempts WHERE id = $1',
      [attemptId],
    );
    // Its own refusal, so the orchestrator never retries it, and an audit row records it.
    expect(row[0]?.result).toMatchObject({
      outcome: 'refused',
      reasons: ['submit_without_intent'],
    });
    const audit = await q<{ action: string }>(
      'SELECT action FROM audit_events WHERE target_id = $1',
      [appId],
    );
    expect(audit).toEqual([{ action: 'application.submit.anomaly' }]);
  });

  // Before the test that reports a challenge: that one starts the board's cooldown, after which
  // nothing on this board is sent automatically.
  describe('T-1022: the invisible-check switch at the attempt and at the click', () => {
    const lastMove = async (id: string) =>
      (
        await q<{ event: string; reason: string | null }>(
          'SELECT event, reason FROM application_events WHERE application_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1',
          [id],
        )
      )[0];
    const click = (token: string, checkClass?: string) =>
      post('submit-intent', token, checkClass === undefined ? { none: true } : { checkClass });
    // The table sends more in one day than the profile's limit of five; the limit is not its
    // subject, so the profile and the approval get the most they may have (25 and 20), and the table stays under it.
    beforeAll(async () => {
      await q('UPDATE profiles SET daily_cap = 25, weekly_cap = 100 WHERE user_id = $1', [A]);
      await grant({ dailyLimit: 20 });
    });
    afterAll(async () => {
      await q('UPDATE profiles SET daily_cap = 5, weekly_cap = 25 WHERE user_id = $1', [A]);
      await grant();
    });
    afterEach(() => {
      state.passive = false;
    });

    it.each([
      [true, true],
      [false, false],
      ['true', false],
      [1, false],
      [null, false],
      [undefined, false],
    ])(
      'T-1022 AC 2: the early answer with the attempt is open only for exactly true (%j)',
      async (stored, open) => {
        const { token } = await setup();
        state.passive = stored;
        const bundle = (await post('bundle', token)).json<{ passiveChecks: boolean }>();
        expect(bundle.passiveChecks).toBe(open);
      },
    );

    // Early answer x answer at the click x class. The early answer never decides the click.
    const ANSWERS = [true, false, 'true', 1, null] as const;
    // An invisible check: every pair of answers. No check: it does not depend on them, so six
    // pairs stand for the rest (each allowed row is a send that counts toward the day).
    const rows = [
      ...ANSWERS.flatMap((early) =>
        ANSWERS.map((atClick) => ({ cls: 'passive' as const, early, atClick })),
      ),
      ...(
        [
          [true, true],
          [false, false],
          [true, false],
          [false, true],
          [null, null],
          [1, 'true'],
        ] as const
      ).map(([early, atClick]) => ({ cls: 'none' as const, early, atClick })),
    ];
    it.each(rows)('T-1022 AC 2: class %j', async ({ early, atClick, cls }) => {
      const { appId, token, attemptId } = await setup();
      state.passive = early;
      await post('bundle', token);
      state.passive = atClick;
      const res = (await click(token, cls)).json<{ allowed: boolean; reason?: string }>();
      const sent = cls === 'none' || atClick === true;
      if (sent) {
        expect(res).toMatchObject({ allowed: true });
        expect(await attemptState(attemptId)).toBe('submit_intent');
        expect(await stateOf(appId)).toBe('submitting');
      } else {
        expect(res).toEqual({ allowed: false, reason: 'passive_check_closed' });
        // Refused before the intent: the attempt is as it was, and the person sends this one.
        expect(await attemptState(attemptId)).toBe('bundle_served');
        expect(await stateOf(appId)).toBe('awaiting_review');
        expect(await lastMove(appId)).toEqual({
          event: 'demote_lane',
          reason: 'captcha_or_login_wall',
        });
      }
    });

    it('T-1022 AC 3: the switch closed between the start and the click: no intent, and the application is not submitting', async () => {
      const { appId, token, attemptId } = await setup();
      state.passive = true;
      expect((await post('bundle', token)).json<{ passiveChecks: boolean }>().passiveChecks).toBe(
        true,
      );
      state.passive = false;
      expect((await click(token, 'passive')).json()).toEqual({
        allowed: false,
        reason: 'passive_check_closed',
      });
      const row = await q<{ state: string; submit_intent_at: Date | null }>(
        'SELECT state, submit_intent_at FROM auto_attempts WHERE id = $1',
        [attemptId],
      );
      expect(row).toEqual([{ state: 'bundle_served', submit_intent_at: null }]);
      expect(await stateOf(appId)).not.toBe('submitting');
    });

    it('T-1022 AC 2: a click request with no class, or with any other class, is refused and changes nothing', async () => {
      const { appId, token, attemptId } = await setup();
      state.passive = true;
      await post('bundle', token);
      for (const body of [undefined, 'interactive', 'unclassified', '']) {
        expect((await click(token, body)).statusCode).toBe(400);
      }
      expect(await attemptState(attemptId)).toBe('bundle_served');
      expect(await stateOf(appId)).toBe('auto_ready');
    });

    it('T-1022 AC 2: an unreadable switch at the click is closed for a page with an invisible check', async () => {
      const { appId, token, attemptId } = await setup();
      state.passive = true;
      await post('bundle', token);
      state.routeThrows = true;
      const res = (await click(token, 'passive')).json<{ allowed: boolean }>();
      state.routeThrows = false;
      expect(res.allowed).toBe(false);
      expect(await attemptState(attemptId)).toBe('bundle_served');
      expect(await stateOf(appId)).toBe('awaiting_review');
    });
  });

  it('flags a challenge on the trace so the board cooldown applies', async () => {
    const { appId, token } = await setup();
    await post('bundle', token);
    const body = { ...RESULT, outcome: 'challenge', challenge: 'captcha' };
    expect((await post('result', token, body)).statusCode).toBe(200);
    const traces = await q<{ challenge_detected: boolean }>(
      'SELECT challenge_detected FROM attempt_traces WHERE application_id = $1',
      [appId],
    );
    expect(traces).toEqual([{ challenge_detected: true }]);
    expect(await stateOf(appId)).toBe('auto_ready');
  });

  it('rejects a result with an unknown field or value', async () => {
    const { token } = await setup();
    await post('bundle', token);
    expect((await post('result', token, { ...RESULT, answer: 'x' })).statusCode).toBe(400);
    expect((await post('result', token, { ...RESULT, outcome: 'maybe' })).statusCode).toBe(400);
  });

  it('keeps users apart: a token claiming another user finds nothing', async () => {
    const { token } = await setup();
    const parts = token.split('.');
    const swapped = [B, parts[1], parts[2]].join('.');
    expect((await post('bundle', swapped)).statusCode).toBe(401);
  });
});
