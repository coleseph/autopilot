/**
 * T-956 ask once against real Postgres 16, through the real answer preparation: a plain question
 * whose wording looks like one we never guess offers the intents it may be, the person's choice
 * is used at the next preparation, and a question the person answered for this application is not
 * asked a second time. Skipped when DATABASE_URL is unset.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomUUID } from 'node:crypto';
import type { FormField, FormSchema } from '@autopilot/ats-core';
import {
  applyTransition,
  listOpenNeedsYou,
  recordFormSchema,
  resolveNeedsYouItem,
  type DataAccess,
  type NeedsYouAction,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { AskedFieldSchema, confirmMapping } from '@autopilot/intents';
import type { Gateway } from '@autopilot/llm-gateway';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { QuestionMatcher } from '../apply/fields.js';
import { prepareApplicationAnswers } from './flow.js';

const A = randomUUID();
const trace = testTraceOrigin();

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
      key: 'question_1',
      signature: 'p:auth',
      label: 'Are you legally authorized to work in the United States?',
      family: 'single',
      answerType: 'single_select',
      options: [
        { label: 'Yes', value: '1' },
        { label: 'No', value: '0' },
      ],
    }),
    field({ key: 'question_2', signature: 'p:colour', label: 'Favourite colour?' }),
  ],
};

describe.skipIf(DATABASE_URL === undefined)('T-956 ask once in answer preparation', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  /** The person's own requests run as the app role: the worker may not write a confirmation. */
  let web: DataAccess;
  let app = '';
  const gateway = { run: vi.fn() } as unknown as Gateway;
  // Nothing matches: both questions reach the person as plain questions.
  const matcher: QuestionMatcher = { match: () => Promise.resolve({ kind: 'unknown' }) };
  const q = async <T extends object>(sql: string, args: unknown[] = []): Promise<T[]> =>
    (await tdb.pool.query<T>(sql, args)).rows;
  const prepare = () =>
    prepareApplicationAnswers({ data, gateway, matcher }, { userId: A, applicationId: app, trace });
  const open = () => data.withUserTx(A, (tx) => listOpenNeedsYou(tx));
  const resolve = (itemId: string, resolution: NeedsYouAction) =>
    web.withUserTx(A, (tx) =>
      resolveNeedsYouItem(tx, { itemId, actor: `user:${A}`, trace, resolution }),
    );
  const answers = () =>
    q<{ field_signature: string; status: string; intent_key: string | null; value: string | null }>(
      'SELECT field_signature, status, intent_key, value FROM application_answers WHERE application_id = $1 ORDER BY field_signature',
      [app],
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker');
    web = await loginDataAccess(tdb, 'app');
    await q("INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'w_a', 'a@x.test')", [A]);
    await q(
      "INSERT INTO question_intents (key, version, label, risk_class, sensitivity, answer_type, inheritance_rule) VALUES ('work_authorization', 1, 'Authorized to work', 'risky', 'S2', 'yes_no', 'account_only')",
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
    const job =
      (
        await q<{ id: string }>(
          "INSERT INTO jobs (title, company_id, board_id, external_id, terms_flags) VALUES ('Engineer', $1, $2, '123', $3::jsonb) RETURNING id",
          [company, board, JSON.stringify(TEST_TERMS_FLAGS)],
        )
      )[0]?.id ?? '';
    await data.withSystemTx(
      { scope: 'application_runner', userId: A, reason: 'test', trace },
      (tx) =>
        recordFormSchema(tx, {
          jobId: job,
          ats: 'greenhouse',
          signature: 'form:ask-once',
          source: 'api',
          schema: SCHEMA,
        }),
    );
    app =
      (
        await q<{ id: string }>(
          "INSERT INTO applications (user_id, state, lane, ats, job_id) VALUES ($1, 'queued', 'one_tap', 'greenhouse', $2) RETURNING id",
          [A, job],
        )
      )[0]?.id ?? '';
    await data.withUserTx(A, async (tx) => {
      for (const event of ['start_draft', 'draft_ready', 'route_to_lane'] as const)
        await applyTransition(tx, { applicationId: app, event, actor: 'system', trace });
    });
  });

  afterAll(async () => {
    await data.close();
    await web.close();
    await tdb.drop();
  });

  it('T-956 AC 4: a plain question that looks risky offers what it may be asking; a harmless one offers nothing', async () => {
    expect(await prepare()).toMatchObject({ status: 'prepared', needsYou: 2 });
    const items = await open();
    const auth = items.find((i) => i.questionText?.includes('authorized'));
    const colour = items.find((i) => i.questionText === 'Favourite colour?');
    expect(auth).toMatchObject({ intentKey: null, reason: 'unknown_question' });
    expect(auth?.mappingChoices).toContain('work_authorization');
    // A risky-looking question is never saved by its wording (the store refuses it).
    expect(colour).toMatchObject({ intentKey: null, mappingChoices: [], canSave: true });
  });

  it('T-956 AC 4: the chosen intent is used at the next preparation, never a guess, and a question answered for this application is not asked again', async () => {
    const items = await open();
    const auth = items.find((i) => i.questionText?.includes('authorized'));
    const colour = items.find((i) => i.questionText === 'Favourite colour?');
    if (auth === undefined || colour === undefined) throw new Error('fixture');
    await resolve(colour.id, { action: 'answer', text: 'Green', save: false });
    const out = await resolve(auth.id, {
      action: 'confirm_mapping',
      intentKey: 'work_authorization',
    });
    if (out.mapping === null) throw new Error('no mapping');
    const mapping = out.mapping;
    // What the API does with the result: the intents store is the only writer.
    await web.withUserTx(A, (tx) =>
      confirmMapping(
        tx,
        A,
        AskedFieldSchema.parse(mapping.askedField),
        mapping.intentKey,
        new Date(),
      ),
    );
    expect(await open()).toEqual([]);

    expect(await prepare()).toMatchObject({ status: 'prepared', fields: 1, needsYou: 1 });
    expect(await answers()).toEqual([
      // The person has no saved answer to that question: it is asked under the intent they named.
      {
        field_signature: 'p:auth',
        status: 'needs_you',
        intent_key: 'work_authorization',
        value: null,
      },
      // Their own answer for this application is still there.
      { field_signature: 'p:colour', status: 'ready', intent_key: null, value: 'Green' },
    ]);
    const again = await open();
    expect(again.map((i) => [i.questionText, i.intentKey, i.mappingChoices])).toEqual([
      ['Are you legally authorized to work in the United States?', 'work_authorization', []],
    ]);
  });
});
