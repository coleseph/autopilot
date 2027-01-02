/**
 * T-754 part 3: the step-fill routes against real Postgres 16. The system rule here is made up and
 * reads example addresses only; no page is opened and nothing is sent anywhere. The switch is
 * opened through the test-only terms source (production stays at nobody). Skipped when
 * DATABASE_URL is unset.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { UserKey } from '@autopilot/crypto';
import { listApplications, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  openFillSwitchForOwnerForTest,
  type TestDatabase,
} from '@autopilot/db/testing';
import { keyOf, saveQuestionAnswer } from '@autopilot/intents';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDeps } from '../../test/helpers';
import {
  FAKE_STEP_SYSTEM as FAKE,
  FILL_TEST_ENTRY as ENTRY,
  FILL_TEST_SOURCE as SOURCE,
  newStepFillApp,
  seedStepFill,
} from '../../test/step-fill';
import { buildApp } from '../app';
import type { Database } from '../deps';
import { createApplicationsService } from '../applications/service';
import { createStepFillService } from './service';

const A = randomUUID();
const B = randomUUID();
const HOST = 'https://apply.workable.example';
const at = (tenant: string, job: string) => `${HOST}/${tenant}/j/${job}/apply`;
const UNKNOWN_Q = 'q1:text:0000000000000000';
const QUESTION = { family: 'text', label: 'Which editor do you use?', options: [] } as const;

describe.skipIf(DATABASE_URL === undefined)('T-754 step-fill routes (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;
  let company = '';
  const apps: Record<string, string> = {};

  const call = (user: string, path: string, body: object) =>
    app.inject({
      method: 'POST',
      url: path.startsWith('/v1/') ? path : `/v1/extension/step-fill/${path}`,
      headers: { 'x-test-user': user, 'x-test-audience': 'extension' },
      payload: body,
    });
  const q = async <T extends object>(sql: string, args: unknown[] = []): Promise<T[]> =>
    (await tdb.pool.query<T>(sql, args)).rows;
  const state = async (id: string) =>
    (await q<{ state: string }>('SELECT state FROM applications WHERE id = $1', [id]))[0]?.state;
  const audits = async (action: string) =>
    Number(
      (
        await q<{ n: string }>('SELECT count(*) AS n FROM audit_events WHERE action = $1', [action])
      )[0]?.n,
    );

  const newApp = (user: string, job: string, ats = 'workable', upTo = 3) =>
    newStepFillApp({ tdb, data, company }, user, job, ats, upTo);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app');
    company = await seedStepFill(tdb, A, B);
    apps.one = await newApp(A, 'JOB1');
    apps.two = await newApp(A, 'JOB2');
    apps.three = await newApp(A, 'JOB3');
    apps.early = await newApp(A, 'JOB4', 'workable', 2);
    apps.gh = await newApp(A, 'JOB5', 'greenhouse');
    apps.b = await newApp(B, 'JOB1');
    await data.withUserTx(A, (tx) =>
      saveQuestionAnswer(tx, {
        userId: A,
        field: QUESTION,
        intentKey: null,
        value: 'vim',
        companyId: company,
        reuseEverywhere: false,
        now: new Date(),
      }),
    );
    const db: Database = {
      withUserTx: (u, fn) => data.withUserTx(u, (tx) => fn(tx)),
      ping: () => Promise.resolve(),
    };
    const stepFill = createStepFillService({
      db,
      keys: { get: (u) => Promise.resolve(new UserKey(u, 1, randomBytes(32))) },
      tenants: [FAKE],
      terms: SOURCE,
    });
    const keys = { get: (u: string) => Promise.resolve(new UserKey(u, 1, randomBytes(32))) };
    const applications = createApplicationsService({
      adapters: [],
      allowFixtureHosts: false,
      selfSent: { db, keys },
    });
    app = await buildApp(testDeps({ db, stepFill, applications }));
  });

  afterAll(async () => {
    await app.close();
    await data.close();
    await tdb.drop();
  });

  it('T-754 AC 6: with the switch at nobody, nothing opens', async () => {
    const res = await call(A, 'open', { url: at('exampleco', 'JOB1') });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ allowed: false, reason: 'switch_off' });
    expect(await audits('fill.session_opened')).toBe(0);
  });

  it('T-754 AC 5: an address no system rule places is not a form', async () => {
    for (const url of [
      'https://jobs.exampleco.test/apply/JOB1',
      'https://apply.workable.example.evil.test/exampleco/j/JOB1/apply',
      `${HOST}/exampleco/sign-in`,
    ]) {
      expect((await call(A, 'open', { url })).json(), url).toEqual({
        allowed: false,
        reason: 'not_a_form',
      });
    }
  });

  let session = '';
  it('T-754 AC 6: opened for the pilot owner only, it opens for them and for nobody else', async () => {
    await openFillSwitchForOwnerForTest(tdb, {
      entry: ENTRY,
      registerVersion: 'fill-terms-v1',
      owner: A,
    });

    expect((await call(B, 'open', { url: at('exampleco', 'JOB1') })).json()).toEqual({
      allowed: false,
      reason: 'switch_off',
    });
    const res = await call(A, 'open', { url: at('exampleco', 'JOB1') });
    const body = res.json<{
      allowed: boolean;
      sessionId: string;
      applicationId: string;
      notice: { seen: boolean };
      savedQuestionKeys: string[];
    }>();
    expect(body).toMatchObject({
      allowed: true,
      applicationId: apps.one,
      system: 'workable',
      tenant: 'exampleco',
      jobRef: 'JOB1',
      notice: { version: 'fill-notice-v1', seen: false },
    });
    expect(body.savedQuestionKeys).toEqual([keyOf(QUESTION)]);
    session = body.sessionId;
    expect(await audits('fill.session_opened')).toBe(1);
  });

  it('T-754 AC 5: another tenant, a job with no application and an unready one get nothing', async () => {
    const reason = async (url: string) =>
      (await call(A, 'open', { url })).json<{ reason?: string }>().reason;
    expect(await reason(at('otherco', 'JOB1'))).toBe('no_application');
    expect(await reason(at('exampleco', 'NOJOB'))).toBe('no_application');
    expect(await reason(`${HOST}/exampleco/j/JOB4/apply`)).toBe('not_ready');
  });

  const values = (user: string, over: object = {}) =>
    call(user, 'values', {
      sessionId: session,
      url: at('exampleco', 'JOB1'),
      answerKeys: ['email', 'phone', 'legal_name', 'eeo_gender', 'no_such_key', 'linkedin_url'],
      questionKeys: [keyOf(QUESTION), UNKNOWN_Q],
      ...over,
    });

  it('T-754 AC 6: no values before the notice is read, and only the current notice can be read', async () => {
    expect((await values(A)).json()).toEqual({ allowed: false, reason: 'notice_unread' });
    expect(
      (await call(A, 'notice', { system: 'workable', version: 'fill-notice-v0' })).statusCode,
    ).toBe(409);
    expect(
      (await call(A, 'notice', { system: 'workable', version: 'fill-notice-v1' })).json(),
    ).toEqual({ seen: true });
  });

  it('T-754 AC 2 and AC 3: a press gets ordinary answers, and sensitive ones never leave', async () => {
    // A report with no press before it is refused: there is nothing to count.
    const early = await call(A, 'result', {
      sessionId: session,
      filled: 1,
      hadValue: 0,
      yours: 0,
      neverFilled: 0,
      s3Keys: [],
    });
    expect(early.statusCode).toBe(409);

    const res = await values(A);
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      answers: { key: string; value: string }[];
      questions: { key: string; value: string }[];
      withheld: { key: string; why: string }[];
    }>();
    expect(Object.fromEntries(body.answers.map((a) => [a.key, a.value]))).toEqual({
      email: 'a@x.test',
      phone: '+1 555 0100',
      legal_name: 'Ada Example',
    });
    expect(body.questions).toEqual([{ key: keyOf(QUESTION), value: 'vim' }]);
    const why = Object.fromEntries(body.withheld.map((w) => [w.key, w.why]));
    expect(why.eeo_gender).toBe('sensitive');
    expect(why.no_such_key).toBe('sensitive');
    expect(why.linkedin_url).toBe('no_answer');
    expect(why[UNKNOWN_Q]).toBe('no_answer');
    expect(res.body).not.toContain('not a real answer');

    // The session is pinned: the same session at another tenant or job gets nothing.
    expect((await values(A, { url: at('exampleco', 'JOB2') })).json()).toEqual({
      allowed: false,
      reason: 'session_ended',
    });
    expect((await values(A, { url: at('otherco', 'JOB1') })).json()).toMatchObject({
      allowed: false,
    });
    // Another person with this session id gets nothing.
    expect((await values(B)).json()).toMatchObject({ allowed: false });
  });

  const result = (user: string, over: object = {}) =>
    call(user, 'result', {
      sessionId: session,
      filled: 3,
      hadValue: 1,
      yours: 0,
      neverFilled: 2,
      s3Keys: [],
      ...over,
    });

  it('T-754 AC 4: a fill is recorded as counts, numbered by the server', async () => {
    // The bodies are strict: a label, a value or any other word from a page has no field to ride in.
    for (const extra of [{ label: 'Why us?' }, { value: 'typed by the person' }, { fields: [] }]) {
      expect((await result(A, extra)).statusCode, JSON.stringify(extra)).toBe(400);
      expect((await values(A, extra)).statusCode, JSON.stringify(extra)).toBe(400);
    }
    expect((await result(A, { s3Keys: ['eeo_gender'] })).statusCode).toBe(400);
    expect((await result(B)).statusCode).toBe(404);
    expect((await result(A)).json()).toEqual({ stepNo: 1 });
    expect((await result(A)).json()).toEqual({ stepNo: 2 });
    const rows = await q<{ filled: number; never_filled: number }>(
      'SELECT filled, never_filled FROM step_fills WHERE session_id = $1 ORDER BY step_no',
      [session],
    );
    expect(rows).toEqual([
      { filled: 3, never_filled: 2 },
      { filled: 3, never_filled: 2 },
    ]);
    expect(await audits('fill.step_filled')).toBe(2);
  });

  const confirmed = (user: string, over: object = {}) =>
    call(user, 'confirmed', {
      sessionId: session,
      url: `${HOST}/exampleco/j/JOB1/done`,
      trustedPress: true,
      ...over,
    });

  it('T-754 AC 7: sent only after the person pressed and the site confirmed, on the pinned tenant', async () => {
    expect((await confirmed(B)).statusCode).toBe(404);
    for (const over of [
      { trustedPress: false },
      { url: `${HOST}/otherco/j/JOB1/done` },
      { url: `${HOST}/exampleco/j/JOB2/done` },
      { url: 'https://jobs.exampleco.test/thanks' },
    ]) {
      expect((await confirmed(A, over)).json(), JSON.stringify(over)).toEqual({
        state: 'manual_prep',
        changed: false,
      });
    }
    expect(await state(apps.one ?? '')).toBe('manual_prep');

    expect((await confirmed(A)).json()).toEqual({ state: 'submitted', changed: true });
    const ev = await q<{ reason: string; actor: string }>(
      "SELECT reason, actor FROM application_events WHERE application_id = $1 AND event = 'mark_submitted_manually'",
      [apps.one],
    );
    expect(ev).toEqual([{ reason: 'site_confirmed', actor: `user:${A}` }]);
    expect(await audits('application.submit.site_confirmed')).toBe(1);
    const s = await q<{ ended_reason: string; trusted: boolean }>(
      'SELECT ended_reason, trusted_press_at IS NOT NULL AS trusted FROM step_fill_sessions WHERE id = $1',
      [session],
    );
    expect(s).toEqual([{ ended_reason: 'site_confirmed', trusted: true }]);
    // A second report changes nothing, and a sent application is not opened again.
    expect((await confirmed(A)).json()).toEqual({ state: 'submitted', changed: false });
    expect((await call(A, 'open', { url: at('exampleco', 'JOB1') })).json()).toEqual({
      allowed: false,
      reason: 'not_ready',
    });
  });

  it('T-754 AC 7: a confirmation with no fill in the session changes nothing', async () => {
    const open = (await call(A, 'open', { url: at('exampleco', 'JOB3') })).json<{
      sessionId: string;
    }>();
    const res = await confirmed(A, {
      sessionId: open.sessionId,
      url: `${HOST}/exampleco/j/JOB3/done`,
    });
    expect(res.json()).toEqual({ state: 'manual_prep', changed: false });
  });

  it('T-754 AC 5: a visible check stops filling for that application for good', async () => {
    const open = (await call(A, 'open', { url: at('exampleco', 'JOB2') })).json<{
      sessionId: string;
    }>();
    expect(
      (await call(B, 'ended', { sessionId: open.sessionId, reason: 'check' })).statusCode,
    ).toBe(404);
    expect((await call(A, 'ended', { sessionId: open.sessionId, reason: 'check' })).json()).toEqual(
      { ended: true },
    );
    expect(await audits('fill.check_seen')).toBe(1);
    expect((await call(A, 'open', { url: at('exampleco', 'JOB2') })).json()).toEqual({
      allowed: false,
      reason: 'check_seen',
    });
    expect(
      (
        await call(A, 'values', {
          sessionId: open.sessionId,
          url: at('exampleco', 'JOB2'),
          answerKeys: ['email'],
          questionKeys: [],
        })
      ).json(),
    ).toEqual({ allowed: false, reason: 'check_seen' });
  });

  it('T-754 AC 7: "I sent it myself" (T-1021) is the person\'s word and ends the open session', async () => {
    const say = (user: string, id: string) =>
      app.inject({
        method: 'POST',
        url: `/v1/applications/${id}/mark-sent`,
        headers: { 'x-test-user': user, 'x-test-audience': 'mobile' },
      });
    const sessionsOf = (id: string) =>
      q<{ ended_reason: string | null }>(
        'SELECT ended_reason FROM step_fill_sessions WHERE application_id = $1',
        [id],
      );
    apps.seven = await newApp(A, 'JOB7');
    const open = (await call(A, 'open', { url: at('exampleco', 'JOB7') })).json<{
      sessionId?: string;
    }>();
    expect(open.sessionId).toBeDefined();
    expect((await say(B, apps.seven)).statusCode).toBe(404);
    expect(await sessionsOf(apps.seven)).toEqual([{ ended_reason: null }]);
    expect((await say(A, apps.seven)).json()).toEqual({ state: 'submitted' });
    expect(await sessionsOf(apps.seven)).toEqual([{ ended_reason: 'user_reported' }]);
    expect((await say(A, apps.two ?? '')).json()).toEqual({ state: 'submitted' });
    expect((await say(A, apps.two ?? '')).json()).toEqual({ state: 'submitted' });
    const ev = await q<{ reason: string }>(
      "SELECT reason FROM application_events WHERE application_id = $1 AND event = 'mark_submitted_manually'",
      [apps.two],
    );
    expect(ev).toEqual([{ reason: 'user_reported' }]);
    expect(await audits('application.submit.self_reported')).toBe(2);
    // Lists can say "sent, you told me": the flag is on the reported one only.
    const list = await data.withUserTx(A, (tx) => listApplications(tx, A, {}));
    const flagged = list.items.filter((i) => i.sentReported).map((i) => i.id);
    expect(flagged.sort()).toEqual([apps.seven, apps.two].sort());
    expect(await state(apps.b ?? '')).toBe('manual_prep');

    // The same role posted a second time is not opened: a reported send blocks a second application.
    const again = await newApp(A, 'JOB6');
    await q(
      `UPDATE jobs SET duplicate_of = (SELECT job_id FROM applications WHERE id = $1)
        WHERE id = (SELECT job_id FROM applications WHERE id = $2)`,
      [apps.two, again],
    );
    expect((await call(A, 'open', { url: at('exampleco', 'JOB6') })).json()).toEqual({
      allowed: false,
      reason: 'duplicate_applied',
    });
  });

  it('T-754 AC 6: permission changes are audited by system name only', async () => {
    expect((await call(A, 'permission', { system: 'workable', granted: true })).json()).toEqual({
      recorded: true,
    });
    await call(A, 'permission', { system: 'workable', granted: false });
    const rows = await q<{ action: string; target_type: string; target_id: string }>(
      "SELECT action, target_type, target_id FROM audit_events WHERE action LIKE 'fill.permission_%' ORDER BY created_at, action",
    );
    expect(rows.map((r) => [r.action, r.target_type, r.target_id])).toEqual([
      ['fill.permission_granted', 'fill_system', 'workable'],
      ['fill.permission_removed', 'fill_system', 'workable'],
    ]);
  });
});
