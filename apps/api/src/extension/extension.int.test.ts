/** T-408 extension routes against real Postgres 16: fill session, S3 audit, outcome, save job, isolation. Skipped when DATABASE_URL is unset. */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { greenhouse } from '@autopilot/ats-adapters';
import { FillPlanSchema, type FormField, type FormSchema } from '@autopilot/ats-core';
import { UserKey } from '@autopilot/crypto';
import {
  applyTransition,
  encryptField,
  recordFormSchema,
  saveApplicationAnswer,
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
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDeps } from '../../test/helpers';
import { buildApp } from '../app';
import type { Database } from '../deps';
import { AppError } from '@autopilot/contracts';
import type { RenderedResume } from '../applications/documents-types';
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
    // The resume upload (T-704 §8): optional, so a plan without one only skips it.
    field({
      key: 'resume',
      signature: 'gh:resume',
      label: 'Resume',
      family: 'file',
      answerType: 'file',
      required: false,
      accept: ['.pdf', '.docx'],
    }),
  ],
};

describe.skipIf(DATABASE_URL === undefined)('T-408 extension routes (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  // The form-schema write is the application runner's (a worker scope), never the API login's.
  let worker: DataAccessHandle;
  let app: FastifyInstance;
  let appA = '';
  const keyA = new UserKey(A, 1, randomBytes(32));
  const keyB = new UserKey(B, 1, randomBytes(32));
  /** What the stubbed render answers: no tailored resume unless a test sets one. */
  let tailored: RenderedResume | null | 'refused' = null;
  const presigned: string[] = [];

  const call = (user: string, url: string, body: object) =>
    app.inject({
      method: 'POST',
      url,
      headers: { 'x-test-user': user, 'x-test-audience': 'extension' },
      payload: body,
    });
  const q = async <T extends object>(sql: string, args: unknown[] = []): Promise<T[]> =>
    (await tdb.pool.query<T>(sql, args)).rows;

  const approve = (user: string, id: string) =>
    data.withUserTx(user, (tx) =>
      applyTransition(tx, {
        applicationId: id,
        event: 'approve',
        actor: `user:${user}`,
        trace: testTraceOrigin(),
      }),
    );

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
          trace: testTraceOrigin(),
        });
      }
    });
    return id;
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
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
    await worker.withSystemTx(
      { scope: 'application_runner', userId: A, reason: 'test', trace: testTraceOrigin() },
      (tx) =>
        recordFormSchema(tx, {
          jobId: job,
          ats: 'greenhouse',
          signature: 'form:test',
          source: 'api',
          schema: SCHEMA,
        }),
    );
    // Approved below, once its answers exist: an answer written after approval revises it (T-708).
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
          trace: testTraceOrigin(),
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
    await approve(A, appA);

    const db: Database = {
      withUserTx: (u, fn) => data.withUserTx(u, (tx) => fn(tx)),
      ping: () => Promise.resolve(),
    };
    const extension = createExtensionService({
      db,
      // No tailored resume in these tests: the uploaded file is attached (T-704 §8 is in
      // documents.int.test.ts).
      documents: {
        ensureResume: () =>
          tailored === 'refused'
            ? Promise.reject(
                new AppError('conflict', 'x', [{ path: 'resume', code: 'too_many_pages' }]),
              )
            : Promise.resolve(tailored),
      },
      keys: { get: (u) => Promise.resolve(u === A ? keyA : keyB) },
      adapters: [greenhouse],
      allowFixtureHosts: false,
      files: {
        downloadUrl: (u, f, o) => {
          presigned.push(`${u}:${f}:${String(o.ttlSeconds)}`);
          return Promise.resolve({
            url: `https://files.example.test/${f}?sig=x`,
            expiresInSeconds: 300,
          });
        },
      },
    });
    app = await buildApp(testDeps({ db, extension }));
  });

  afterAll(async () => {
    await app.close();
    await data.close();
    await worker.close();
    await tdb.drop();
  });

  it('builds the plan for the caller’s own application, no-store, S3 only where exact', async () => {
    const res = await call(A, '/v1/extension/fill-session', { url: URL_OK });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.json<{ applicationId: string; state: string; plan: unknown }>();
    expect(body.applicationId).toBe(appA);
    expect(body.state).toBe('approved');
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

  it('CO-16: an auto-flagged posting is never filled; a reviewer clear lifts it', async () => {
    const [{ job_id: jobId } = { job_id: '' }] = await q<{ job_id: string }>(
      'SELECT job_id FROM applications WHERE id = $1',
      [appA],
    );
    await q(
      `INSERT INTO posting_report_flags (job_id, report_count, auto_signals, auto_flagged_at, auto_content_hash)
       VALUES ($1, 0, ARRAY['payment_request'], now(), 'h1')`,
      [jobId],
    );
    const refused = await call(A, '/v1/extension/fill-session', { url: URL_OK });
    expect(refused.statusCode).toBe(409);
    expect(refused.json<{ error: { details: unknown } }>().error.details).toEqual([
      { path: 'job', code: 'posting_flagged' },
    ]);
    // The refusal reads nothing S3 and plans nothing.
    expect(JSON.stringify(refused.json())).not.toContain('Female');
    await q('UPDATE posting_report_flags SET auto_cleared_at = now() WHERE job_id = $1', [jobId]);
    expect((await call(A, '/v1/extension/fill-session', { url: URL_OK })).statusCode).toBe(200);
    await q('DELETE FROM posting_report_flags WHERE job_id = $1', [jobId]);
  });

  it('T-952 AC 3: a role already sent through another copy is not filled', async () => {
    const [{ job_id: jobId } = { job_id: '' }] = await q<{ job_id: string }>(
      'SELECT job_id FROM applications WHERE id = $1',
      [appA],
    );
    const [{ id: root } = { id: '' }] = await q<{ id: string }>(
      "INSERT INTO jobs (title, external_id, terms_flags) VALUES ('Engineer', 'orig', $1::jsonb) RETURNING id",
      [JSON.stringify(TEST_TERMS_FLAGS)],
    );
    const sent = await newApp(A, root);
    const client = await tdb.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.state_transition', $1, true)", [sent]);
      await client.query("UPDATE applications SET state = 'submitting' WHERE id = $1", [sent]);
      await client.query(
        "INSERT INTO application_events (user_id, application_id, from_state, to_state, event, actor) VALUES ($1, $2, 'awaiting_review', 'submitting', 'start_submit', 'system')",
        [A, sent],
      );
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    await q('UPDATE jobs SET duplicate_of = $2 WHERE id = $1', [jobId, root]);
    const refused = await call(A, '/v1/extension/fill-session', { url: URL_OK });
    expect(refused.statusCode).toBe(409);
    expect(refused.json<{ error: { details: unknown } }>().error.details).toEqual([
      { path: 'state', code: 'duplicate_applied' },
    ]);
    expect(JSON.stringify(refused.json())).not.toContain('Female');
    await q('UPDATE jobs SET duplicate_of = NULL WHERE id = $1', [jobId]);
    expect((await call(A, '/v1/extension/fill-session', { url: URL_OK })).statusCode).toBe(200);
  });

  it('an embedded fill is audited with ids only; the embedder host is display data and not stored (T-726)', async () => {
    const res = await call(A, '/v1/extension/fill-session', {
      url: `${URL_OK}?embed=1`,
      embeddedIn: { host: 'careers.acme.com' },
    });
    expect(res.statusCode).toBe(200);
    const rows = await q<{ target_type: string; target_id: string }>(
      "SELECT target_type, target_id FROM audit_events WHERE user_id = $1 AND action = 'extension.fill_embedded'",
      [A],
    );
    expect(rows).toEqual([{ target_type: 'application', target_id: appA }]);
    expect(
      JSON.stringify(await q('SELECT * FROM audit_events WHERE user_id = $1', [A])),
    ).not.toContain('careers.acme.com');
    // A plain fill leaves no such row.
    await call(A, '/v1/extension/fill-session', { url: URL_OK });
    expect(
      await q(
        "SELECT 1 FROM audit_events WHERE user_id = $1 AND action = 'extension.fill_embedded'",
        [A],
      ),
    ).toHaveLength(1);
  });

  it.each([
    'CAREERS.acme.com',
    'a b.example',
    'evil.example/path',
    'user@evil.example',
    '..',
    'x'.repeat(260),
    'https://careers.acme.com',
    'xn--bcher-kva.example',
  ])('refuses a bad embedder host %j', async (host) => {
    const res = await call(A, '/v1/extension/fill-session', { url: URL_OK, embeddedIn: { host } });
    expect(res.statusCode).toBe(host.startsWith('xn--') ? 200 : 400);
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

  it('resume file: only a clean resume this application attaches, only for its owner', async () => {
    const file = async (user: string, status: string) =>
      (
        await q<{ id: string }>(
          "INSERT INTO files (user_id, purpose, object_key, original_filename, mime_sniffed, size_bytes, sha256, scan_status) VALUES ($1, 'resume', $2, 'cv.pdf', 'application/pdf', 2048, 'x', $3) RETURNING id",
          [user, `u/${user}/resume/${randomUUID()}`, status],
        )
      )[0]?.id ?? '';
    const attached = await file(A, 'clean');
    const other = await file(A, 'clean');
    const pending = await file(A, 'pending');
    await data.withUserTx(A, async (tx) => {
      for (const [sig, id] of [
        ['gh:resume', attached],
        ['gh:resume-2', pending],
      ] as const) {
        await saveApplicationAnswer(tx, {
          trace: testTraceOrigin(),
          userId: A,
          applicationId: appA,
          fieldSignature: sig,
          intentKey: 'resume',
          decision: 'stored',
          status: 'ready',
          answerRef: `file:${id}`,
          value: null,
          factIds: [],
          validatorReport: { source: 'account' },
          promptVersion: null,
        });
      }
    });
    await approve(A, appA);
    const ask = (user: string, fileId: string) =>
      call(user, `/v1/applications/${appA}/file`, { fileId });

    const ok = await ask(A, attached);
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({
      url: `https://files.example.test/${attached}?sig=x`,
      expiresInSeconds: 300,
      name: 'cv.pdf',
      mimeType: 'application/pdf',
      size: 2048,
    });
    // Another file of the same user, a file not yet scanned clean, and another user: 404.
    expect((await ask(A, other)).statusCode).toBe(404);
    expect((await ask(A, pending)).statusCode).toBe(404);
    expect((await ask(B, attached)).statusCode).toBe(404);
    expect(presigned).toEqual([`${A}:${attached}:90`]);
    // One audit event per read, with the file id only.
    const audits = await q<{ target_type: string; target_id: string }>(
      "SELECT target_type, target_id FROM audit_events WHERE user_id = $1 AND action = 'extension.file_read'",
      [A],
    );
    expect(audits).toEqual([{ target_type: 'file', target_id: attached }]);
    // The web app cannot use this route.
    const web = await app.inject({
      method: 'POST',
      url: `/v1/applications/${appA}/file`,
      headers: { 'x-test-user': A, 'x-csrf-token': 'csrf-1' },
      payload: { fileId: attached },
    });
    expect([401, 403]).toContain(web.statusCode);
  });

  it('T-704: an approved plan attaches the tailored resume inline, never the upload in its place', async () => {
    const fill = async () => {
      const r = await call(A, '/v1/extension/fill-session', { url: URL_OK });
      expect(r.statusCode).toBe(200);
      const ops = r.json<{ plan: { ops: { signature: string; kind: string; file?: unknown }[] } }>()
        .plan.ops;
      return ops.find((o) => o.signature === 'gh:resume');
    };
    const uploaded = await fill();
    expect(uploaded).toMatchObject({ kind: 'attach', file: { name: 'cv.pdf' } });
    expect(uploaded?.file).not.toHaveProperty('delivery');

    const fileId = randomUUID();
    tailored = {
      fileId,
      filename: 'resume.pdf',
      mimeType: 'application/pdf',
      sha256: 'a'.repeat(64),
      bytes: Buffer.from('%PDF-1.7'),
    };
    expect(await fill()).toMatchObject({
      kind: 'attach',
      file: {
        fileId,
        name: 'resume.pdf',
        mimeType: 'application/pdf',
        size: 8,
        delivery: 'inline',
      },
    });

    // A refused render leaves the field to the user; the old upload is not attached instead.
    tailored = 'refused';
    expect(await fill()).toBeUndefined();
    tailored = null;
  });

  it('T-708: fills only an approval that still covers every input', async () => {
    const fill = () => call(A, '/v1/extension/fill-session', { url: URL_OK });
    const state = async () =>
      (await q<{ state: string }>('SELECT state FROM applications WHERE id = $1', [appA]))[0]
        ?.state;
    const lastEvent = async () =>
      (
        await q<{ event: string; actor: string; reason: string | null }>(
          'SELECT event, actor, reason FROM application_events WHERE application_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1',
          [appA],
        )
      )[0];

    // The user changes a stored (self-ID) answer the plan fills by reference.
    await q("UPDATE answers SET source = 'user' WHERE user_id = $1", [A]);
    const stale = await fill();
    expect(stale.statusCode).toBe(409);
    expect(stale.json<{ error: { details: unknown } }>().error.details).toEqual([
      { path: 'state', code: 'awaiting_review' },
      { path: 'applicationId', code: appA },
    ]);
    expect(await state()).toBe('awaiting_review');
    expect(await lastEvent()).toEqual({
      event: 'revise',
      actor: `user:${A}`,
      reason: 'answers_changed',
    });

    // Not approved: refused with the state, and nothing else is written.
    const unapproved = await fill();
    expect(unapproved.statusCode).toBe(409);
    expect(unapproved.json<{ error: { details: unknown } }>().error.details).toEqual([
      { path: 'state', code: 'awaiting_review' },
      { path: 'applicationId', code: appA },
    ]);
    expect((await lastEvent())?.event).toBe('revise');

    await approve(A, appA);
    expect((await fill()).statusCode).toBe(200);

    // A worker re-preparing an answer sends the application back to review in its own write.
    await data.withUserTx(A, (tx) =>
      saveApplicationAnswer(tx, {
        trace: testTraceOrigin(),
        userId: A,
        applicationId: appA,
        fieldSignature: 'gh:email',
        intentKey: 'email',
        decision: 'stored',
        status: 'ready',
        answerRef: 'account:email',
        value: null,
        factIds: [],
        validatorReport: { source: 'account' },
        promptVersion: null,
      }),
    );
    expect(await state()).toBe('awaiting_review');
    expect(await lastEvent()).toEqual({
      event: 'revise',
      actor: 'worker:answer_prep',
      reason: 'answers_changed',
    });
    expect((await fill()).statusCode).toBe(409);
    await approve(A, appA);
    expect((await fill()).statusCode).toBe(200);
  });

  it('outcome: non-submit outcomes leave the state alone', async () => {
    for (const outcome of ['validation_errors', 'challenge', 'abandoned']) {
      const res = await call(A, `/v1/applications/${appA}/outcome`, {
        outcome,
        filled: 2,
        needsYou: 1,
        issues: 1,
      });
      expect(res.json()).toEqual({ state: 'approved', changed: false });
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
        trace: testTraceOrigin(),
      }),
    );
    const late = await post(A);
    expect(late.statusCode).toBe(409);
  });

  it('resume file: refused once the application is no longer fillable', async () => {
    const [row] = await q<{ ref: string }>(
      "SELECT answer_ref AS ref FROM application_answers WHERE application_id = $1 AND field_signature = 'gh:resume'",
      [appA],
    );
    const res = await call(A, `/v1/applications/${appA}/file`, {
      fileId: (row?.ref ?? '').slice('file:'.length),
    });
    expect(res.statusCode).toBe(409);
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
