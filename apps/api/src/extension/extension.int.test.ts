/** T-408 extension routes against real Postgres 16: fill session, S3 audit, outcome, save job, isolation. Skipped when DATABASE_URL is unset. */
import { randomBytes, randomUUID } from 'node:crypto';
import { greenhouse } from '@autopilot/ats-adapters';
import { FillPlanSchema, type FormField, type FormSchema } from '@autopilot/ats-core';
import { UserKey } from '@autopilot/crypto';
import {
  applyTransition,
  createDataAccess,
  encryptField,
  recordFormSchema,
  saveApplicationAnswer,
  type DataAccess,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from '@autopilot/db/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDeps } from '../../test/helpers';
import { buildApp } from '../app';
import type { Database } from '../deps';
import { createExtensionService } from './service';

const A = randomUUID();
const B = randomUUID();
const URL_OK = 'https://boards.greenhouse.io/acme/jobs/123#apply';

const field = (
  over: Partial<FormField> & Pick<FormField, 'key' | 'signature' | 'label'>,
): FormField => ({
  family: 'text',
  answerType: 'text',
  options: [],
  required: true,
  section: 'standard',
  sensitivity: 'S1',
  ...over,
});

const SCHEMA: FormSchema = {
  version: 1,
  ats: 'greenhouse',
  source: 'api',
  fields: [
    field({
      key: 'email',
      signature: 'gh:email',
      label: 'Email',
      answerType: 'email',
      knownIntent: 'email',
    }),
    field({
      key: 'gender',
      signature: 'gh:eeo-1',
      label: 'Gender',
      family: 'single',
      answerType: 'single_select',
      options: [
        { label: 'Female', value: '1' },
        { label: 'Male', value: '2' },
      ],
      required: false,
      section: 'eeoc',
      sensitivity: 'S3',
      knownIntent: 'eeo_gender',
    }),
    // An S3 question with no vendor name and no reviewed mapping: never filled.
    field({
      key: 'question_9',
      signature: 'gh:custom-9',
      label: 'Which race do you identify as?',
      family: 'single',
      answerType: 'single_select',
      options: [{ label: 'Asian', value: '1' }],
      required: false,
      section: 'demographic',
      sensitivity: 'S3',
    }),
  ],
};

describe.skipIf(DATABASE_URL === undefined)('T-408 extension routes (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;
  let appA = '';
  const keyA = new UserKey(A, 1, randomBytes(32));
  const keyB = new UserKey(B, 1, randomBytes(32));

  const call = (user: string, url: string, body: object) =>
    app.inject({
      method: 'POST',
      url,
      headers: { 'x-test-user': user, 'x-test-audience': 'extension' },
      payload: body,
    });
  const q = async <T extends object>(sql: string, args: unknown[] = []): Promise<T[]> =>
    (await tdb.pool.query<T>(sql, args)).rows;

  /** A One-tap application walked to awaiting_review through the state machine. */
  const newApp = async (user: string, jobId: string): Promise<string> => {
    const id =
      (
        await q<{ id: string }>(
          "INSERT INTO applications (user_id, state, lane, ats, job_id) VALUES ($1, 'queued', 'one_tap', 'greenhouse', $2) RETURNING id",
          [user, jobId],
        )
      )[0]?.id ?? '';
    await data.withUserTx(user, async (tx) => {
      for (const event of ['start_draft', 'draft_ready', 'route_to_lane'] as const) {
        await applyTransition(tx, {
          applicationId: id,
          event,
          actor: 'system',
          trace: { traceId: null },
        });
      }
    });
    return id;
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(DATABASE_URL ?? '');
    url.pathname = `/${tdb.name}`;
    data = createDataAccess({ connectionString: url.href });
    for (const [id, n] of [
      [A, 'a'],
      [B, 'b'],
    ] as const) {
      await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${n}`,
        `${n}@x.test`,
      ]);
    }
    const intents: Record<string, string> = {};
    for (const [key, sens, type] of [
      ['email', 'S2', 'email'],
      ['eeo_gender', 'S3', 'single_select'],
      ['eeo_race', 'S3', 'single_select'],
    ] as const) {
      const r = await q<{ id: string }>(
        "INSERT INTO question_intents (key, version, label, risk_class, sensitivity, answer_type) VALUES ($1, 1, $1, 'safe', $2, $3) RETURNING id",
        [key, sens, type],
      );
      intents[key] = r[0]?.id ?? '';
    }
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
    const job =
      (
        await q<{ id: string }>(
          "INSERT INTO jobs (title, company_id, board_id, external_id, terms_flags) VALUES ('Engineer', $1, $2, '123', $3::jsonb) RETURNING id",
          [company, board, JSON.stringify(TEST_TERMS_FLAGS)],
        )
      )[0]?.id ?? '';
    await data.withSystemTx(
      { scope: 'application_runner', userId: A, reason: 'test', traceId: 't1' },
      (tx) =>
        recordFormSchema(tx, {
          jobId: job,
          ats: 'greenhouse',
          signature: 'form:test',
          source: 'api',
          schema: SCHEMA,
        }),
    );
    appA = await newApp(A, job);

    // S3 answers for A, encrypted with A's key and bound to their row ids.
    const s3 = async (intent: string, choices: string[]) => {
      const id = randomUUID();
      const enc = encryptField(
        keyA,
        { userId: A, table: 'answers', column: 'enc_value', rowId: id },
        choices,
      );
      await q(
        "INSERT INTO answers (id, user_id, intent_id, enc_value, source) VALUES ($1, $2, $3, $4, 'user')",
        [id, A, intents[intent], Buffer.from(enc)],
      );
      return id;
    };
    const gender = await s3('eeo_gender', ['Female']);
    const race = await s3('eeo_race', ['Asian']);
    await data.withUserTx(A, async (tx) => {
      const row = (sig: string, intentKey: string, ref: string, source: string) =>
        saveApplicationAnswer(tx, {
          userId: A,
          applicationId: appA,
          fieldSignature: sig,
          intentKey,
          decision: 'stored',
          status: 'ready',
          answerRef: ref,
          value: null,
          factIds: [],
          validatorReport: { source },
          promptVersion: null,
        });
      await row('gh:email', 'email', 'account:email', 'account');
      await row('gh:eeo-1', 'eeo_gender', `answer:${gender}`, 'account');
      await row('gh:custom-9', 'eeo_race', `answer:${race}`, 'account');
    });

    const db: Database = {
      withUserTx: (u, fn) => data.withUserTx(u, (tx) => fn(tx)),
      ping: () => Promise.resolve(),
    };
    const extension = createExtensionService({
      db,
      keys: { get: (u) => Promise.resolve(u === A ? keyA : keyB) },
      adapters: [greenhouse],
      allowFixtureHosts: false,
    });
    app = await buildApp(testDeps({ db, extension }));
  });

  afterAll(async () => {
    await app.close();
    await data.close();
    await tdb.drop();
  });

  it('builds the plan for the caller’s own application, no-store, S3 only where exact', async () => {
    const res = await call(A, '/v1/extension/fill-session', { url: URL_OK });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.json<{ applicationId: string; state: string; plan: unknown }>();
    expect(body.applicationId).toBe(appA);
    expect(body.state).toBe('awaiting_review');
    const plan = FillPlanSchema.parse(body.plan);
    expect(plan.ops).toEqual([
      expect.objectContaining({ signature: 'gh:email', kind: 'type', value: 'a@x.test' }),
      expect.objectContaining({ signature: 'gh:eeo-1', kind: 'choose', option: 'Female' }),
    ]);
    // The fuzzy-mapped S3 field is absent from the ops and was never decrypted.
    expect(JSON.stringify(plan)).not.toContain('Asian');
    const left = [...plan.needsYou, ...plan.skipped].find((n) => n.signature === 'gh:custom-9');
    expect(left?.reason).toMatch(/s3_not_exact|ref_missing/);
  });

  it('audits each S3 decrypt with ids only, never values', async () => {
    const rows = await q<{ action: string; target_type: string; reason: string | null }>(
      "SELECT action, target_type, reason FROM audit_events WHERE user_id = $1 AND action = 'answers.s3_fill_read'",
      [A],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.target_type).toBe('answer');
    const all = JSON.stringify(await q('SELECT * FROM audit_events WHERE user_id = $1', [A]));
    expect(all).not.toContain('Female');
  });

  it('another user gets 404 for the same page', async () => {
    const res = await call(B, '/v1/extension/fill-session', { url: URL_OK });
    expect(res.statusCode).toBe(404);
  });

  it('a page with no adapter, a LinkedIn page and a loopback page are 404', async () => {
    for (const url of [
      'https://example.com/acme/jobs/123',
      'https://www.linkedin.com/jobs/view/123',
      'http://127.0.0.1:4100/greenhouse/acme/jobs/123',
    ]) {
      expect((await call(A, '/v1/extension/fill-session', { url })).statusCode).toBe(404);
    }
  });

  it('web sessions cannot open a fill session (extension audience only)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/extension/fill-session',
      headers: { 'x-test-user': A, 'x-csrf-token': 'csrf-1' },
      payload: { url: URL_OK },
    });
    expect([401, 403]).toContain(res.statusCode);
  });

  it('outcome: non-submit outcomes leave the state alone', async () => {
    for (const outcome of ['validation_errors', 'challenge', 'abandoned']) {
      const res = await call(A, `/v1/applications/${appA}/outcome`, {
        outcome,
        filled: 2,
        needsYou: 1,
        issues: 1,
      });
      expect(res.json()).toEqual({ state: 'awaiting_review', changed: false });
    }
  });

  it('outcome: another user’s application is 404', async () => {
    const res = await call(B, `/v1/applications/${appA}/outcome`, {
      outcome: 'submitted',
      filled: 0,
      needsYou: 0,
      issues: 0,
    });
    expect(res.statusCode).toBe(404);
  });

  it('outcome submitted: snapshot, mark_submitted_manually by the user, reason extension_observed, audited', async () => {
    const res = await call(A, `/v1/applications/${appA}/outcome`, {
      outcome: 'submitted',
      filled: 2,
      needsYou: 0,
      issues: 0,
    });
    expect(res.json()).toEqual({ state: 'submitted', changed: true });
    const ev = await q<{ event: string; actor: string; reason: string }>(
      'SELECT event, actor, reason FROM application_events WHERE application_id = $1 ORDER BY created_at DESC LIMIT 1',
      [appA],
    );
    expect(ev[0]).toEqual({
      event: 'mark_submitted_manually',
      actor: `user:${A}`,
      reason: 'extension_observed',
    });
    expect(
      await q('SELECT 1 FROM application_snapshots WHERE application_id = $1', [appA]),
    ).toHaveLength(1);
    expect(
      await q(
        "SELECT 1 FROM audit_events WHERE user_id = $1 AND action = 'application.submit.observed'",
        [A],
      ),
    ).toHaveLength(1);
    // Repeating the report changes nothing.
    const again = await call(A, `/v1/applications/${appA}/outcome`, {
      outcome: 'submitted',
      filled: 2,
      needsYou: 0,
      issues: 0,
    });
    expect(again.json()).toEqual({ state: 'submitted', changed: false });
  });

  it('a submitted application can no longer be filled (409 with the state)', async () => {
    const res = await call(A, '/v1/extension/fill-session', { url: URL_OK });
    expect(res.statusCode).toBe(409);
    expect(res.json<{ error: { details: unknown } }>().error.details).toEqual([
      { path: 'state', code: 'submitted' },
    ]);
  });

  it('undo: only the owner, only while the observed submit is the latest event', async () => {
    const post = (user: string) =>
      app.inject({
        method: 'POST',
        url: `/v1/applications/${appA}/undo-submit`,
        headers: { 'x-test-user': user, 'x-test-audience': 'extension' },
      });
    expect((await post(B)).statusCode).toBe(404);
    const undone = await post(A);
    expect(undone.json()).toEqual({ state: 'awaiting_review' });
    const ev = await q<{ event: string; actor: string }>(
      'SELECT event, actor FROM application_events WHERE application_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1',
      [appA],
    );
    expect(ev[0]).toEqual({ event: 'undo_observed_submit', actor: `user:${A}` });
    expect(
      await q(
        "SELECT 1 FROM audit_events WHERE user_id = $1 AND action = 'application.submit.undo'",
        [A],
      ),
    ).toHaveLength(1);
    // Nothing to undo now.
    expect((await post(A)).statusCode).toBe(409);
    // Submit again, then a later event (an employer acknowledgement) closes the window.
    const again = await call(A, `/v1/applications/${appA}/outcome`, {
      outcome: 'submitted',
      filled: 2,
      needsYou: 0,
      issues: 0,
    });
    expect(again.json()).toEqual({ state: 'submitted', changed: true });
    await data.withUserTx(A, (tx) =>
      applyTransition(tx, {
        applicationId: appA,
        event: 'acknowledge',
        actor: 'system',
        trace: { traceId: null },
      }),
    );
    const late = await post(A);
    expect(late.statusCode).toBe(409);
  });

  it('saves a job: URL (no fragment) and title only, once per URL, per user', async () => {
    const first = await call(A, '/v1/jobs/save', { url: URL_OK, title: '  Engineer  ' });
    const second = await call(A, '/v1/jobs/save', {
      url: 'https://boards.greenhouse.io/acme/jobs/123',
      title: 'x',
    });
    expect(first.json<{ created: boolean }>().created).toBe(true);
    expect(second.json<{ id: string; created: boolean }>()).toEqual({
      id: first.json<{ id: string }>().id,
      created: false,
    });
    const rows = await q<{ url: string; title: string }>(
      'SELECT url, title FROM saved_links WHERE user_id = $1',
      [A],
    );
    expect(rows).toEqual([
      { url: 'https://boards.greenhouse.io/acme/jobs/123', title: 'Engineer' },
    ]);
    expect(
      (await call(B, '/v1/jobs/save', { url: URL_OK, title: 'Engineer' })).json<{
        created: boolean;
      }>().created,
    ).toBe(true);
  });

  it('refuses credentials in the URL', async () => {
    const res = await call(A, '/v1/jobs/save', {
      url: 'https://u:p@boards.greenhouse.io/acme/jobs/1',
      title: 'x',
    });
    expect(res.statusCode).toBe(400);
  });
});
