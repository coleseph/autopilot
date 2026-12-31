/**
 * T-956 ask once against real Postgres: the person says which offered intent a plain question
 * asks, and an answer typed for one application is told apart from a stored reference.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  loadReadyAnswers,
  saveApplicationAnswer,
  typedAnswerSignatures,
} from './application-answers.js';
import { applyTransition } from './applications.js';
import { type Database } from './client.js';
import {
  listOpenNeedsYou,
  raiseApplicationNeedsYou,
  raiseFieldNeedsYou,
  resolveNeedsYouItem,
  type NeedsYouAction,
  type RaiseFieldItem,
} from './needs-you.js';
import { withUserTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('T-956 ask once: needs-you items', () => {
  let tdb: TestDatabase;
  let db: Database;
  const a = randomUUID();
  const trace = testTraceOrigin();
  const actor = `user:${a}` as const;

  const one = async (text: string, values: unknown[] = []): Promise<string> => {
    const r = await tdb.pool.query<{ id: string }>(text, values);
    const id = r.rows[0]?.id;
    if (id === undefined) throw new Error('no row');
    return id;
  };
  /** An application through the real transitions: in review, or paused before its draft. */
  const application = async (
    events: readonly ('start_draft' | 'draft_ready' | 'route_to_lane')[],
  ) => {
    const id = await one(
      "INSERT INTO applications (user_id, state, lane, ats) VALUES ($1, 'queued', 'one_tap', 'greenhouse') RETURNING id",
      [a],
    );
    await withUserTx(db, a, async (tx) => {
      for (const event of events)
        await applyTransition(tx, { applicationId: id, event, actor: 'system', trace });
    });
    return id;
  };
  const stateOf = async (id: string): Promise<string | undefined> =>
    (await tdb.pool.query<{ state: string }>('SELECT state FROM applications WHERE id = $1', [id]))
      .rows[0]?.state;
  const field = (applicationId: string, over: Partial<RaiseFieldItem> = {}): RaiseFieldItem => ({
    userId: a,
    applicationId,
    fieldSignature: 'q_notice',
    intentKey: 'notice_period',
    reason: 'not_composable',
    questionText: 'What is your notice period?',
    normalizedQuestion: 'what is your notice period',
    options: [],
    suggestedAnswer: null,
    suggestedFactIds: [],
    ...over,
  });
  const resolve = (itemId: string, resolution: NeedsYouAction) =>
    withUserTx(db, a, (tx) => resolveNeedsYouItem(tx, { itemId, actor, trace, resolution }));

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    await tdb.pool.query(
      "INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'wos_a', 'a@example.test')",
      [a],
    );
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('T-956 AC 4: the person says which offered intent a plain question asks; anything else is refused, and the answers are prepared again', async () => {
    const id = await application(['start_draft', 'draft_ready', 'route_to_lane']);
    const asked = { family: 'boolean', label: 'Are you authorized to work here?', options: [] };
    const plain = field(id, {
      fieldSignature: 'q_auth',
      intentKey: null,
      reason: 'unknown_question',
      questionText: asked.label,
      askedField: asked,
      mappingChoices: ['salary_expectation', 'Not A Key', 'eeo_gender'],
    });
    const item = await withUserTx(db, a, (tx) => raiseFieldNeedsYou(tx, plain));
    // An item about a known intent offers nothing, whatever the worker passed.
    const mapped = await withUserTx(db, a, (tx) =>
      raiseFieldNeedsYou(
        tx,
        field(id, { askedField: asked, mappingChoices: ['salary_expectation'] }),
      ),
    );
    const listed = await withUserTx(db, a, (tx) => listOpenNeedsYou(tx));
    expect(listed.find((i) => i.id === item)?.mappingChoices).toEqual([
      'salary_expectation',
      'eeo_gender',
    ]);
    expect(listed.find((i) => i.id === mapped)?.mappingChoices).toEqual([]);

    const confirm = (itemId: string, intentKey: string) =>
      resolve(itemId, { action: 'confirm_mapping', intentKey });
    await expect(confirm(item, 'notice_period')).rejects.toMatchObject({ code: 'not_offered' });
    await expect(confirm(mapped, 'salary_expectation')).rejects.toMatchObject({
      code: 'wrong_kind',
    });
    const out = await confirm(item, 'salary_expectation');
    expect(out).toMatchObject({
      kind: 'done',
      outcome: 'waiting',
      intentKey: null,
      question: null,
      mapping: { askedField: asked, intentKey: 'salary_expectation' },
    });
    // No answer was stored for the field: it comes from the intent's saved answer at the next
    // preparation, which is queued once.
    expect(await withUserTx(db, a, (tx) => loadReadyAnswers(tx, id))).toEqual([]);
    const queued = await tdb.pool.query<{ idempotency_key: string }>(
      "SELECT idempotency_key FROM outbox WHERE topic = 'workflow.prepare_answers' AND payload->>'applicationId' = $1 AND idempotency_key LIKE '%:mapping:%'",
      [id],
    );
    expect(queued.rows).toEqual([{ idempotency_key: `prepare:${id}:mapping:${item}` }]);
    expect(await stateOf(id)).toBe('awaiting_review');
  });

  it('T-956 AC 4: a mapping confirmed while the application is paused is prepared once it resumes', async () => {
    const prepares = async (id: string) =>
      (
        await tdb.pool.query<{ later: boolean }>(
          "SELECT coalesce(available_at > now(), false) AS later FROM outbox WHERE topic = 'workflow.prepare_answers' AND payload->>'applicationId' = $1 AND idempotency_key LIKE '%:mapping:%'",
          [id],
        )
      ).rows.map((r) => (r.later ? 'later' : 'now'));
    const paused = async () => {
      const id = await application(['start_draft', 'draft_ready', 'route_to_lane']);
      await withUserTx(db, a, (tx) =>
        applyTransition(tx, {
          applicationId: id,
          event: 'raise_needs_you',
          actor: 'system',
          reason: 'answers_needed',
          trace,
        }),
      );
      return id;
    };
    const plain = (id: string) =>
      field(id, {
        fieldSignature: 'q_auth',
        intentKey: null,
        reason: 'unknown_question',
        questionText: 'Are you authorized to work here?',
        askedField: { family: 'boolean', label: 'Are you authorized to work here?', options: [] },
        mappingChoices: ['salary_expectation'],
      });
    const confirm = (itemId: string) =>
      resolve(itemId, { action: 'confirm_mapping', intentKey: 'salary_expectation' });

    // The only open item: the confirmation resumes the application, and it is prepared again.
    const alone = await paused();
    const only = await withUserTx(db, a, (tx) => raiseFieldNeedsYou(tx, plain(alone)));
    expect(await confirm(only)).toMatchObject({ outcome: 'resumed' });
    expect(await stateOf(alone)).toBe('awaiting_review');
    expect(await prepares(alone)).toEqual(['now']);

    // Another item is still open: nothing is queued until the last one resumes the application.
    const two = await paused();
    const first = await withUserTx(db, a, (tx) => raiseFieldNeedsYou(tx, plain(two)));
    const second = await withUserTx(db, a, (tx) => raiseFieldNeedsYou(tx, field(two)));
    expect(await confirm(first)).toMatchObject({ outcome: 'waiting' });
    expect(await prepares(two)).toEqual([]);
    await resolve(second, { action: 'answer', text: 'Two weeks', save: false });
    expect(await stateOf(two)).toBe('awaiting_review');
    expect(await prepares(two)).toEqual(['now']);

    // A workflow is waiting to resume the application: the preparation is queued for a little
    // later, when that workflow has moved it on.
    const held = await paused();
    const mine = await withUserTx(db, a, (tx) => raiseFieldNeedsYou(tx, plain(held)));
    const waiting = await withUserTx(db, a, (tx) =>
      raiseApplicationNeedsYou(tx, {
        userId: a,
        applicationId: held,
        reason: 'over_budget',
        workflowId: 'wf-held',
      }),
    );
    expect(await confirm(mine)).toMatchObject({ outcome: 'waiting' });
    expect(await resolve(waiting, { action: 'done' })).toMatchObject({ outcome: 'resuming' });
    expect(await prepares(held)).toEqual(['later']);
  });

  it('T-956: an answer typed for this application is listed as typed; a stored reference is not', async () => {
    const app = await application(['start_draft', 'draft_ready', 'route_to_lane']);
    const item = await withUserTx(db, a, (tx) => raiseFieldNeedsYou(tx, field(app)));
    await resolve(item, { action: 'answer', text: 'Two weeks', save: false });
    await withUserTx(db, a, (tx) =>
      saveApplicationAnswer(tx, {
        userId: a,
        applicationId: app,
        fieldSignature: 'q_email',
        intentKey: null,
        decision: 'stored',
        status: 'ready',
        answerRef: 'account:email',
        value: null,
        factIds: [],
        validatorReport: { source: 'account' },
        promptVersion: null,
        trace,
      }),
    );
    const typed = await withUserTx(db, a, (tx) => typedAnswerSignatures(tx, app));
    expect([...typed]).toEqual(['q_notice']);
  });
});
