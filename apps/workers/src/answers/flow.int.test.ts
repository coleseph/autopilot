/**
 * T-408 part 3a-2 against real Postgres 16: route_to_lane queues answer preparation; the flow
 * stores references in the fill-session grammar, applies the S3 rule, raises needs-you items and
 * never touches another user's application. Skipped when DATABASE_URL is unset.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomUUID } from 'node:crypto';
import type { FormField, FormSchema } from '@autopilot/ats-core';
import {
  applyTransition,
  recordFormSchema,
  requestAnswerPrep,
  type DataAccess,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { askedFieldOf, keyOf } from '@autopilot/intents';
import type { Gateway } from '@autopilot/llm-gateway';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { QuestionMatcher } from '../apply/fields.js';
import { prepareApplicationAnswers } from './flow.js';

const A = randomUUID();
const B = randomUUID();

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
    field({ key: 'email', signature: 'p:email', label: 'Email', knownIntent: 'email' }),
    field({
      key: 'resume',
      signature: 'p:resume',
      label: 'Resume/CV',
      family: 'file',
      answerType: 'file',
      knownIntent: 'resume',
    }),
    field({
      key: 'gender',
      signature: 'p:eeo-1',
      label: 'Gender',
      family: 'single',
      answerType: 'single_select',
      options: [{ label: 'Female', value: '1' }],
      required: false,
      section: 'eeoc',
      sensitivity: 'S3',
      knownIntent: 'eeo_gender',
    }),
    // S3 question matched only by the matcher (suggested): its stored answer is never referenced.
    field({
      key: 'question_9',
      signature: 'p:custom-9',
      label: 'Which race do you identify as?',
      family: 'single',
      answerType: 'single_select',
      options: [{ label: 'Asian', value: '1' }],
      required: false,
      section: 'demographic',
      sensitivity: 'S3',
    }),
    // A required question nobody can answer.
    field({ key: 'question_10', signature: 'p:custom-10', label: 'Favourite colour?' }),
  ],
};

describe.skipIf(DATABASE_URL === undefined)('T-408 answer preparation (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let job = '';
  const run = vi.fn();
  const gateway = { run } as unknown as Gateway;
  const matcher: QuestionMatcher = {
    match: (q) =>
      Promise.resolve(
        q.toLowerCase().includes('race')
          ? { kind: 'matched', intent: 'eeo_race', confidence: 0.9, method: 'lexicon' }
          : { kind: 'unknown' },
      ),
  };
  const q = async <T extends object>(sql: string, args: unknown[] = []): Promise<T[]> =>
    (await tdb.pool.query<T>(sql, args)).rows;

  const newApp = async (user: string, lane: 'one_tap' | 'auto'): Promise<string> => {
    const id =
      (
        await q<{ id: string }>(
          "INSERT INTO applications (user_id, state, lane, ats, job_id) VALUES ($1, 'queued', $2, 'greenhouse', $3) RETURNING id",
          [user, lane, job],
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
    data = await loginDataAccess(tdb, 'worker');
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
    for (const [key, sens, type, rule, risk] of [
      ['email', 'S2', 'email', 'account_only', 'standard'],
      ['resume', 'S1', 'file', 'profile_overridable', 'standard'],
      ['eeo_gender', 'S3', 'single_select', 'account_only', 'risky'],
      ['eeo_race', 'S3', 'single_select', 'account_only', 'risky'],
    ] as const) {
      const r = await q<{ id: string }>(
        'INSERT INTO question_intents (key, version, label, risk_class, sensitivity, answer_type, inheritance_rule) VALUES ($1, 1, $1, $5, $2, $3, $4) RETURNING id',
        [key, sens, type, rule, risk],
      );
      intents[key] = r[0]?.id ?? '';
    }
    for (const intent of ['eeo_gender', 'eeo_race']) {
      await q(
        "INSERT INTO answers (user_id, intent_id, enc_value, source, confirmed_at) VALUES ($1, $2, '\\x00'::bytea, 'user', now())",
        [A, intents[intent]],
      );
    }
    await q(
      "INSERT INTO files (user_id, purpose, object_key, original_filename, mime_sniffed, size_bytes, sha256, scan_status) VALUES ($1, 'resume', 'k/1', 'cv.pdf', 'application/pdf', 1000, $2, 'clean')",
      [A, 'a'.repeat(64)],
    );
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
    job =
      (
        await q<{ id: string }>(
          "INSERT INTO jobs (title, company_id, board_id, external_id, terms_flags) VALUES ('Engineer', $1, $2, '123', $3::jsonb) RETURNING id",
          [company, board, JSON.stringify(TEST_TERMS_FLAGS)],
        )
      )[0]?.id ?? '';
    await data.withSystemTx(
      { scope: 'application_runner', userId: A, reason: 'test', trace: testTraceOrigin() },
      (tx) =>
        recordFormSchema(tx, {
          jobId: job,
          ats: 'greenhouse',
          signature: 'form:prep',
          source: 'api',
          schema: SCHEMA,
        }),
    );
  });

  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('T-956 part 4: routing into a lane queues no preparation (the draft step prepared the answers first)', async () => {
    const oneTap = await newApp(A, 'one_tap');
    const auto = await newApp(A, 'auto');
    const topics = async (id: string) =>
      (
        await q<{ topic: string }>(
          "SELECT topic FROM outbox WHERE payload->>'applicationId' = $1 ORDER BY created_at",
          [id],
        )
      ).map((r) => r.topic);
    expect(await topics(oneTap)).not.toContain('workflow.prepare_answers');
    expect(await topics(auto)).not.toContain('workflow.prepare_answers');
  });

  it('stores refs, applies the S3 rule and raises needs-you items', async () => {
    const id = await newApp(A, 'one_tap');
    const out = await prepareApplicationAnswers(
      { data, gateway, matcher },
      { userId: A, applicationId: id, trace: testTraceOrigin() },
    );
    expect(out).toMatchObject({ status: 'prepared', fields: 5 });
    const rows = await q<{
      field_signature: string;
      status: string;
      answer_ref: string | null;
      value: string | null;
    }>(
      'SELECT field_signature, status, answer_ref, value FROM application_answers WHERE application_id = $1 ORDER BY field_signature',
      [id],
    );
    const by = new Map(rows.map((r) => [r.field_signature, r]));
    expect(by.get('p:email')).toMatchObject({ status: 'ready', answer_ref: 'account:email' });
    expect(by.get('p:resume')?.answer_ref).toMatch(/^file:[0-9a-f-]{36}$/);
    // Exact vendor mapping: the S3 answer is referenced by row id, never by value.
    expect(by.get('p:eeo-1')?.answer_ref).toMatch(/^answer:[0-9a-f-]{36}$/);
    expect(by.get('p:eeo-1')?.value).toBeNull();
    // Suggested mapping: no reference, asked instead.
    expect(by.get('p:custom-9')).toMatchObject({ status: 'needs_you', answer_ref: null });
    expect(by.get('p:custom-10')).toMatchObject({ status: 'needs_you', answer_ref: null });
    const items = await q<{ field_signature: string; suggested_answer: string | null }>(
      "SELECT field_signature, suggested_answer FROM needs_you_items WHERE application_id = $1 AND kind = 'field' ORDER BY field_signature",
      [id],
    );
    expect(items.map((i) => i.field_signature)).toEqual(['p:custom-10', 'p:custom-9']);
    expect(items.every((i) => i.suggested_answer === null)).toBe(true);
    // T-956: the unmapped question keeps the ask-once store's key input, built by the same
    // askedFieldOf the reader uses, so a saved answer is found again.
    const ctx = await q<{ field_signature: string; asked: unknown }>(
      "SELECT field_signature, context->'askedField' AS asked FROM needs_you_items WHERE application_id = $1 AND kind = 'field'",
      [id],
    );
    const colour = SCHEMA.fields.find((f) => f.signature === 'p:custom-10');
    expect(colour).toBeDefined();
    if (colour !== undefined)
      expect(ctx.find((r) => r.field_signature === 'p:custom-10')?.asked).toEqual(
        askedFieldOf(SCHEMA, colour),
      );
    expect(run).not.toHaveBeenCalled();

    // A second run replaces rows and refreshes the same open items.
    await prepareApplicationAnswers(
      { data, gateway, matcher },
      { userId: A, applicationId: id, trace: testTraceOrigin() },
    );
    expect(
      await q('SELECT 1 FROM application_answers WHERE application_id = $1', [id]),
    ).toHaveLength(5);
    expect(
      await q('SELECT 1 FROM needs_you_items WHERE application_id = $1 AND resolved_at IS NULL', [
        id,
      ]),
    ).toHaveLength(2);
  });

  it("skips another user's application and one outside review", async () => {
    const id = await newApp(A, 'one_tap');
    expect(
      await prepareApplicationAnswers(
        { data, gateway, matcher },
        { userId: B, applicationId: id, trace: testTraceOrigin() },
      ),
    ).toEqual({ status: 'skipped', reason: 'not_found' });
    const auto = await newApp(A, 'auto');
    expect(
      await prepareApplicationAnswers(
        { data, gateway, matcher },
        { userId: A, applicationId: auto, trace: testTraceOrigin() },
      ),
    ).toEqual({ status: 'skipped', reason: 'not_ready' });
    expect(await q('SELECT 1 FROM application_answers WHERE user_id = $1', [B])).toHaveLength(0);
  });

  it('T-821 AC 4: answers are not prepared while the form is still being read, and are once it is', async () => {
    const id = await newApp(A, 'one_tap');
    const prepare = () =>
      prepareApplicationAnswers(
        { data, gateway, matcher },
        { userId: A, applicationId: id, trace: testTraceOrigin() },
      );
    await q(
      `INSERT INTO posting_detail_queue (job_id, board_id, crawl_lane, host_key, detail_ref,
                                         listing_hash, reason, priority, queued_at, claim_at, lease_seq)
       SELECT j.id, j.board_id, 'ats_feed', 'boards-api.greenhouse.io', '{"v":1,"slug":"acme","id":"123"}',
              'h', 'changed', 2, now(), now(), nextval('posting_detail_lease_seq')
         FROM jobs j WHERE j.id = $1`,
      [job],
    );
    try {
      expect(await prepare()).toEqual({ status: 'skipped', reason: 'form_being_read' });
      expect(
        await q('SELECT 1 FROM application_answers WHERE application_id = $1', [id]),
      ).toHaveLength(0);
    } finally {
      await q('DELETE FROM posting_detail_queue WHERE job_id = $1', [job]);
    }
    expect((await prepare()).status).toBe('prepared');
  });

  it('a repeated request with nothing changed queues nothing', async () => {
    const id = await newApp(A, 'one_tap');
    const ask = (user: string, app: string) =>
      data.withUserTx(user, (tx) => requestAnswerPrep(tx, user, app, testTraceOrigin()));
    expect(await ask(A, id)).toBe('queued');
    expect(await ask(A, id)).toBe('unchanged');
    await q("UPDATE answers SET updated_at = now() + interval '1 second' WHERE user_id = $1", [A]);
    expect(await ask(A, id)).toBe('queued');
    expect(await ask(B, id)).toBe('not_found');
    const auto = await newApp(A, 'auto');
    expect(await ask(A, auto)).toBe('not_ready');
  });

  it('T-956 AC 4: a question answered once is filled from the saved answer, at another employer too', async () => {
    const other = (
      await q<{ id: string }>(
        "INSERT INTO companies (name, normalized_name) VALUES ('Globex', 'globex') RETURNING id",
      )
    )[0]?.id;
    const colour = SCHEMA.fields.find((f) => f.signature === 'p:custom-10');
    const race = SCHEMA.fields.find((f) => f.signature === 'p:custom-9');
    if (colour === undefined || race === undefined) throw new Error('fixture');
    // B answered the same short question for another employer, and said the race question is eeo_race.
    await q(
      `INSERT INTO question_answers (user_id, question_key, family, value, company_id, confirmed_at)
       VALUES ($1, $2, 'text', 'Green', $3, now())`,
      [B, keyOf(askedFieldOf(SCHEMA, colour)), other],
    );
    await q(
      `INSERT INTO field_mapping_confirmations (user_id, question_key, intent_key, confirmed_at)
       VALUES ($1, $2, 'eeo_race', now())`,
      [B, keyOf(askedFieldOf(SCHEMA, race))],
    );
    const id = await newApp(B, 'one_tap');
    await prepareApplicationAnswers(
      { data, gateway, matcher },
      { userId: B, applicationId: id, trace: testTraceOrigin() },
    );
    const rows = await q<{
      field_signature: string;
      status: string;
      decision: string;
      value: string | null;
      source: string | null;
    }>(
      `SELECT field_signature, status, decision, value, validator_report->>'source' AS source
         FROM application_answers WHERE application_id = $1`,
      [id],
    );
    const by = new Map(rows.map((r) => [r.field_signature, r]));
    expect(by.get('p:custom-10')).toMatchObject({
      status: 'ready',
      decision: 'stored',
      value: 'Green',
      source: 'question_answer',
    });
    // A confirmed mapping is trusted, never exact: it never unlocks an S3 answer.
    expect(by.get('p:custom-9')).toMatchObject({ status: 'needs_you', value: null });
    const items = await q<{ field_signature: string }>(
      "SELECT field_signature FROM needs_you_items WHERE application_id = $1 AND kind = 'field' AND resolved_at IS NULL",
      [id],
    );
    // The saved question is not asked again; B has no gender, resume or race answer, so those are.
    expect(items.map((i) => i.field_signature).sort()).toEqual([
      'p:custom-9',
      'p:eeo-1',
      'p:resume',
    ]);
    // A's application at the same job is untouched by B's answers (RLS).
    const mine = await newApp(A, 'one_tap');
    await prepareApplicationAnswers(
      { data, gateway, matcher },
      { userId: A, applicationId: mine, trace: testTraceOrigin() },
    );
    expect(
      (
        await q<{ status: string }>(
          "SELECT status FROM application_answers WHERE application_id = $1 AND field_signature = 'p:custom-10'",
          [mine],
        )
      )[0]?.status,
    ).toBe('needs_you');
  });
});
