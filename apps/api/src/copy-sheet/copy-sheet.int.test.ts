/** T-732 copy sheet on real Postgres: manual lane only, S3 hidden on the sheet, one audited reveal per request, one shared hourly budget. */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import type { ApplicationEvent, TransitionReason } from '@autopilot/contracts';
import { randomBytes, randomUUID } from 'node:crypto';
import { UserKey } from '@autopilot/crypto';
import { applyTransition, saveApplicationDraft, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { KvUnavailableError, MemoryKv } from '@autopilot/kv';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import { testDeps } from '../../test/helpers';
import { createRevealBudget, REVEALS_PER_HOUR } from '../answers/reveal-budget';
import { createAnswersService } from '../answers/service';
import { buildApp } from '../app';
import { createApplicationsService } from '../applications/service';
import type { Database } from '../deps';
import type { AnswersService } from '../answers/types';
import { createCopySheetService, type CopySheetService } from './service';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const TERMS = JSON.stringify({
  v: 1,
  source: 'test',
  access: 'public_api',
  automatedApply: 'allowed',
  attributionRequired: false,
  rawRetentionDays: 90,
  reviewedAt: '2026-12-19',
});
const VET = 'VETERAN-SECRET-TEXT';

describe.skipIf(DATABASE_URL === undefined)('T-732 copy sheet (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;
  let kv: MemoryKv;
  let answersSvc: AnswersService;
  let sheetSvc: CopySheetService;
  const logs: string[] = [];
  const A = randomUUID();
  const B = randomUUID();
  const keys = new Map<string, UserKey>();
  const keyFor = (u: string): UserKey => {
    let k = keys.get(u);
    if (k === undefined) {
      k = new UserKey(u, 1, randomBytes(32));
      keys.set(u, k);
    }
    return k;
  };
  let manual = '';
  let queued = '';
  const ids: Record<string, string> = {};
  const one = async (text: string, values: unknown[] = []): Promise<string> =>
    (await tdb.pool.query<{ id: string }>(text, values)).rows[0]?.id ?? '';

  /** An application of A walked to its lane's review state through the state machine. */
  const walk = async (job: string, lane: 'manual' | 'one_tap'): Promise<string> => {
    const id = await one(
      "INSERT INTO applications (user_id, job_id, state, lane, ats) VALUES ($1,$2,'queued',$3,'greenhouse') RETURNING id",
      [A, job, lane],
    );
    await data.withUserTx(A, async (tx) => {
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

  const call = (
    user: string,
    url: string,
    opts: { stepUp?: boolean; method?: string; body?: object; extension?: boolean } = {},
  ) =>
    app.inject({
      method: (opts.method ?? 'GET') as 'GET',
      url,
      headers: {
        'x-test-user': user,
        'x-csrf-token': 'csrf-1',
        ...(opts.stepUp === true ? { 'x-test-stepup': '1' } : {}),
        ...(opts.extension === true ? { 'x-test-audience': 'extension' } : {}),
      },
      ...(opts.body === undefined ? {} : { payload: opts.body }),
    });
  const audits = async (action: string) =>
    Number(
      (
        await tdb.pool.query<{ n: string }>(
          'SELECT count(*) AS n FROM audit_events WHERE user_id = $1 AND action = $2',
          [A, action],
        )
      ).rows[0]?.n,
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app', { max: 4 });
    for (const [id, n] of [
      [A, 'a'],
      [B, 'b'],
    ] as const) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
        id,
        `w_${n}${id.slice(0, 4)}`,
        `${n}@example.test`,
      ]);
    }
    await tdb.pool.query(
      "INSERT INTO question_intents (key, version, label, risk_class, sensitivity, answer_type) VALUES ('eeo_gender', 1, 'Gender', 'high', 'S3', 'single_select'), ('veteran_status', 1, 'Veteran', 'high', 'S3', 'text'), ('notice_period', 1, 'Notice period', 'low', 'S1', 'text')",
    );
    const company = await one("INSERT INTO companies (name) VALUES ('Example Co') RETURNING id");
    const job = await one(
      "INSERT INTO jobs (title, company_id, terms_flags, content_hash, canonical_url) VALUES ('Backend Engineer',$1,$2::jsonb,'cs1','https://jobs.example.test/1') RETURNING id",
      [company, TERMS],
    );
    manual = await walk(job, 'manual');
    queued = await walk(job, 'one_tap');
    const db: Database = {
      withUserTx: (u, fn) => data.withUserTx(u, (tx) => fn(tx)),
      ping: () => Promise.resolve(),
    };
    kv = new MemoryKv();
    const reveals = createRevealBudget(kv);
    const keyring = { get: (u: string) => Promise.resolve(keyFor(u)) };
    answersSvc = createAnswersService({ db, keys: keyring, reveals });
    sheetSvc = createCopySheetService({ db, keys: keyring, reveals });
    const sink = (level: string) => (o: unknown, msg?: string) =>
      void logs.push(
        `${level} ${JSON.stringify(o, (_k, v: unknown) => (v instanceof Error ? v.message : v))} ${msg ?? ''}`,
      );
    app = await buildApp(
      testDeps({
        db,
        answers: answersSvc,
        applications: createApplicationsService(),
        copySheet: sheetSvc,
        logger: { error: sink('error'), warn: sink('warn'), info: sink('info') },
        principals: {
          resolve: (h) => {
            const now = Math.floor(Date.now() / 1000);
            return Promise.resolve(
              typeof h['x-test-user'] === 'string'
                ? {
                    userId: h['x-test-user'],
                    audience:
                      h['x-test-audience'] === 'extension'
                        ? ('extension' as const)
                        : ('web' as const),
                    csrfToken: 'csrf-1',
                    sid: 'sid-copy',
                    authTime: now,
                    ...(h['x-test-stepup']
                      ? { stepUp: { method: 'passkey' as const, at: now } }
                      : {}),
                  }
                : null,
            );
          },
        },
      }),
    );
    // The self-ID answer is stored encrypted through the real route.
    const put = await call(A, '/v1/self-id/eeo_gender', {
      method: 'PUT',
      body: { choices: ['female'] },
    });
    expect(put.statusCode, put.body).toBe(200);
    const gender = await one(
      "SELECT a.id FROM answers a JOIN question_intents q ON q.id = a.intent_id WHERE a.user_id = $1 AND q.key = 'eeo_gender'",
      [A],
    );
    for (const appId of [manual, queued]) {
      await data.withUserTx(A, (tx) =>
        saveApplicationDraft(tx, {
          trace: testTraceOrigin(),
          userId: A,
          applicationId: appId,
          resume: { summary: null, sections: [], skills: [] },
          citedFactIds: [],
          fieldLabels: {
            sig_email: 'Email',
            sig_gender: 'Gender',
            sig_vet: 'Veteran status',
            sig_why: 'Why us?',
            sig_notice: 'Notice period',
            sig_new: 'Something new',
          },
        }),
      );
    }
    for (const [sig, intent, decision, status, ref, value] of [
      ['sig_email', null, 'stored', 'ready', 'account:email', null],
      ['sig_gender', 'eeo_gender', 'stored', 'ready', `answer:${gender}`, null],
      ['sig_vet', 'veteran_status', 'derive', 'ready', null, VET],
      ['sig_why', null, 'derive', 'ready', null, 'I like the product.'],
      ['sig_notice', 'notice_period', 'derive', 'ready', null, 'Two weeks'],
      ['sig_new', null, 'needs_you', 'needs_you', null, null],
    ] as const) {
      ids[sig] = await one(
        `INSERT INTO application_answers (user_id, application_id, field_signature, intent_key, decision, status, answer_ref, value)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [A, manual, sig, intent, decision, status, ref, value],
      );
    }
  });
  afterAll(async () => {
    await app.close();
    await data.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    await kv.delete(`reveal:s3:${A}`);
  });

  it('serves the sheet as text with the posting link, and never an S3 value', async () => {
    const res = await call(A, `/v1/applications/${manual}/copy-sheet`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.body).not.toContain(VET);
    expect(res.body).not.toContain('female');
    const body = res.json<{
      postingUrl: string;
      title: string;
      company: string;
      rows: unknown[];
    }>();
    expect(body).toMatchObject({
      postingUrl: 'https://jobs.example.test/1',
      title: 'Backend Engineer',
      company: 'Example Co',
    });
    expect(body.rows).toEqual([
      { kind: 'text', fieldId: ids.sig_email, label: 'Email', value: 'a@example.test' },
      { kind: 'hidden', fieldId: ids.sig_gender, label: 'Gender', intentKey: 'eeo_gender' },
      {
        kind: 'hidden',
        fieldId: ids.sig_vet,
        label: 'Veteran status',
        intentKey: 'veteran_status',
      },
      { kind: 'text', fieldId: ids.sig_why, label: 'Why us?', value: 'I like the product.' },
      { kind: 'text', fieldId: ids.sig_notice, label: 'Notice period', value: 'Two weeks' },
      { kind: 'needs_you', fieldId: ids.sig_new, label: 'Something new' },
    ]);
  });

  it('is a 409 outside manual_prep and a 404 for another user', async () => {
    const other = await call(A, `/v1/applications/${queued}/copy-sheet`);
    expect(other.statusCode, other.body).toBe(409);
    expect((await call(B, `/v1/applications/${manual}/copy-sheet`)).statusCode).toBe(404);
    expect(
      (await call(B, `/v1/applications/${manual}/copy-sheet/${ids.sig_vet}`, { stepUp: true }))
        .statusCode,
    ).toBe(404);
  });

  it('T-759 AC 4: an application the runner stopped serves the link and the prepared answers, and marks nothing as sent', async () => {
    const job = await one('SELECT job_id AS id FROM applications WHERE id = $1', [manual]);
    const before = await one(
      "INSERT INTO applications (user_id, job_id, state, lane, ats) VALUES ($1,$2,'queued','auto','greenhouse') RETURNING id",
      [A, job],
    );
    const after = await one(
      "INSERT INTO applications (user_id, job_id, state, lane, ats) VALUES ($1,$2,'queued','auto','greenhouse') RETURNING id",
      [A, job],
    );
    const move = (applicationId: string, event: ApplicationEvent, reason?: TransitionReason) =>
      data.withUserTx(A, (tx) =>
        applyTransition(tx, {
          applicationId,
          event,
          actor: 'system',
          trace: testTraceOrigin(),
          ...(reason === undefined ? {} : { reason }),
        }),
      );
    for (const id of [before, after]) {
      for (const event of ['start_draft', 'draft_ready', 'route_to_lane'] as const)
        await move(id, event);
      await data.withUserTx(A, (tx) =>
        saveApplicationDraft(tx, {
          trace: testTraceOrigin(),
          userId: A,
          applicationId: id,
          resume: { summary: null, sections: [], skills: [] },
          citedFactIds: [],
          fieldLabels: { sig_why: 'Why us?' },
        }),
      );
      await tdb.pool.query(
        `INSERT INTO application_answers (user_id, application_id, field_signature, intent_key, decision, status, answer_ref, value)
         VALUES ($1,$2,'sig_why',NULL,'derive','ready',NULL,'I like the product.')`,
        [A, id],
      );
      // Ready for the runner: no sheet, the application is not the person's to send.
      expect((await call(A, `/v1/applications/${id}/copy-sheet`)).statusCode).toBe(409);
    }
    // A visible check or a login before the click: handed back for one click of the person's own.
    await move(before, 'demote_lane', 'captcha_or_login_wall');
    // A check after the click (an emailed code): interrupted, then the person says they looked.
    await move(after, 'start_submit');
    await move(after, 'submit_interrupted', 'submit_interrupted');
    expect((await call(A, `/v1/applications/${after}/copy-sheet`)).statusCode).toBe(409);
    await move(after, 'resolve_needs_you');
    for (const id of [before, after]) {
      const res = await call(A, `/v1/applications/${id}/copy-sheet`);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toMatchObject({
        postingUrl: 'https://jobs.example.test/1',
        rows: [{ kind: 'text', label: 'Why us?', value: 'I like the product.' }],
      });
      expect((await call(B, `/v1/applications/${id}/copy-sheet`)).statusCode).toBe(404);
      const state = await tdb.pool.query<{ state: string; lane: string }>(
        'SELECT state, lane FROM applications WHERE id = $1',
        [id],
      );
      expect(state.rows[0]).toEqual({ state: 'awaiting_review', lane: 'one_tap' });
    }
  });

  it('needs step-up to show a hidden field, then returns it and writes one audit row', async () => {
    const before = await audits('answers.s3.view');
    const denied = await call(A, `/v1/applications/${manual}/copy-sheet/${ids.sig_vet}`);
    expect(denied.statusCode).toBe(403);
    expect(await audits('answers.s3.view')).toBe(before);

    const vet = await call(A, `/v1/applications/${manual}/copy-sheet/${ids.sig_vet}`, {
      stepUp: true,
    });
    expect(vet.statusCode, vet.body).toBe(200);
    expect(vet.json()).toEqual({ fieldId: ids.sig_vet, value: VET });
    expect(vet.headers['cache-control']).toBe('no-store');
    expect(await audits('answers.s3.view')).toBe(before + 1);

    // Encrypted self-ID choices are decrypted for the owner and joined for pasting.
    const gender = await call(A, `/v1/applications/${manual}/copy-sheet/${ids.sig_gender}`, {
      stepUp: true,
    });
    expect(gender.json()).toEqual({ fieldId: ids.sig_gender, value: 'female' });
    expect(await audits('answers.s3.view')).toBe(before + 2);
  });

  it('is web only: an extension token is refused before anything is read', async () => {
    const before = await audits('answers.s3.view');
    const url = `/v1/applications/${manual}/copy-sheet/${ids.sig_vet}`;
    const res = await call(A, url, { stepUp: true, extension: true });
    expect(res.statusCode).toBe(403);
    expect(res.body).not.toContain(VET);
    expect(
      (await call(A, `/v1/applications/${manual}/copy-sheet`, { extension: true })).statusCode,
    ).toBe(403);
    expect(await audits('answers.s3.view')).toBe(before);
  });

  it('refuses plain, needs-you and unknown rows, which the sheet already shows or cannot show', async () => {
    const before = await audits('answers.s3.view');
    for (const id of [ids.sig_why, ids.sig_new, randomUUID()]) {
      const res = await call(A, `/v1/applications/${manual}/copy-sheet/${id}`, { stepUp: true });
      expect(res.statusCode, id).toBe(404);
    }
    expect(await audits('answers.s3.view')).toBe(before);
  });

  // The route layer's own `auth` rate class (a separate store in tests) caps requests per minute,
  // so the hourly budget is exercised on the services the two routes call.
  it('shares one hourly reveal budget with selfId.get and refuses the 31st reveal', async () => {
    for (let i = 0; i < REVEALS_PER_HOUR - 1; i++) {
      await expect(sheetSvc.field(A, manual, ids.sig_vet ?? '')).resolves.toBe(VET);
    }
    await expect(answersSvc.selfIdGet(A, 'eeo_gender')).resolves.toEqual(['female']);
    const refused = { code: 'rate_limited', details: [{ path: 'reveal', code: 'hourly_limit' }] };
    await expect(sheetSvc.field(A, manual, ids.sig_vet ?? '')).rejects.toMatchObject(refused);
    await expect(answersSvc.selfIdGet(A, 'eeo_gender')).rejects.toMatchObject(refused);
    // Another user's budget is their own (B has no answer, so the read gets as far as the row).
    await expect(answersSvc.selfIdGet(B, 'eeo_gender')).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('fails closed when the shared store is down: nothing is decrypted or audited', async () => {
    const before = await audits('answers.s3.view');
    const original = kv.hit.bind(kv);
    kv.hit = () => Promise.reject(new KvUnavailableError());
    try {
      await expect(sheetSvc.field(A, manual, ids.sig_vet ?? '')).rejects.toMatchObject({
        code: 'unavailable',
      });
      await expect(answersSvc.selfIdGet(A, 'eeo_gender')).rejects.toMatchObject({
        code: 'unavailable',
      });
    } finally {
      kv.hit = original;
    }
    expect(await audits('answers.s3.view')).toBe(before);
  });

  // The capturing logger is the app's only logger (Fastify's own is off), so it sees the request,
  // error-handler and audit paths of every test above, including refused and failed reveals.
  it('never writes a shown value or a response body to the logs', () => {
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.join('\n')).not.toMatch(/"value":|copy-sheet\/[0-9a-f-]+"?.*"body"/);
    expect(logs.join('\n')).not.toContain(VET);
    expect(logs.join('\n')).not.toContain('female');
  });
});
