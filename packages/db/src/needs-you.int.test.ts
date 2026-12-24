/**
 * T-410 needs-you queue against real Postgres: raising is idempotent, the list carries context and
 * suggestion provenance, resolving an item fills the field and resumes the paused application
 * (AC 1), a saved answer records a user observation (AC 2), and RLS keeps users apart.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadReadyAnswers } from './application-answers.js';
import { applyTransition } from './applications.js';
import { type Database } from './client.js';
import {
  listOpenNeedsYou,
  needsYouItemExists,
  NeedsYouConflictError,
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
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

async function sqlCode(pool: TestDatabase['pool'], text: string, values: unknown[]) {
  try {
    await pool.query(text, values);
    return 'ok';
  } catch (err) {
    return (err as { code?: string }).code ?? 'unknown';
  }
}

describe.skipIf(DATABASE_URL === undefined)('T-410 needs-you queue', () => {
  let tdb: TestDatabase;
  let db: Database;
  const a = randomUUID();
  const b = randomUUID();
  let jobId = '';
  let factId = '';
  const trace = testTraceOrigin();
  const actor = `user:${a}` as const;

  const one = async (text: string, values: unknown[] = []): Promise<string> => {
    const r = await tdb.pool.query<{ id: string }>(text, values);
    const id = r.rows[0]?.id;
    if (id === undefined) throw new Error('no row');
    return id;
  };

  /** An application paused in needs_you from `drafting` through the real transition path. */
  const pausedApp = async (): Promise<string> => {
    const id = await one(
      "INSERT INTO applications (user_id, job_id, state, lane, ats) VALUES ($1, $2, 'queued', 'one_tap', 'greenhouse') RETURNING id",
      [a, jobId],
    );
    await withUserTx(db, a, async (tx) => {
      await applyTransition(tx, {
        applicationId: id,
        event: 'start_draft',
        actor: 'system',
        trace,
      });
      await applyTransition(tx, {
        applicationId: id,
        event: 'raise_needs_you',
        actor: 'system',
        reason: 'missing_answer',
        trace,
      });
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
    for (const [id, name] of [
      [a, 'a'],
      [b, 'b'],
    ] as const) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `wos_${name}`,
        `${name}@example.test`,
      ]);
    }
    for (const [key, risk, sens] of [
      ['notice_period', 'safe', 'S1'],
      ['salary_expectation', 'risky', 'S2'],
      ['eeo_gender', 'risky', 'S3'],
    ] as const) {
      await tdb.pool.query(
        "INSERT INTO question_intents (key, version, label, risk_class, sensitivity, answer_type) VALUES ($1, 1, $1, $2, $3, 'text')",
        [key, risk, sens],
      );
    }
    const company = await one(
      "INSERT INTO companies (name) VALUES ('Example Payments') RETURNING id",
    );
    jobId = await one(
      "INSERT INTO jobs (title, company_id, terms_flags, content_hash) VALUES ('Backend Engineer', $1, $2::jsonb, 'h1') RETURNING id",
      [company, JSON.stringify(TEST_TERMS_FLAGS)],
    );
    factId = await one(
      "INSERT INTO experience_facts (user_id, text, user_verified_at) VALUES ($1, 'Cut p99 latency by 40%', now()) RETURNING id",
      [a],
    );
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('raising a field twice keeps one open item; a risky intent never keeps a suggestion', async () => {
    const app = await pausedApp();
    const first = await withUserTx(db, a, (tx) => raiseFieldNeedsYou(tx, field(app)));
    const again = await withUserTx(db, a, (tx) =>
      raiseFieldNeedsYou(tx, field(app, { reason: 'compose_failed' })),
    );
    expect(again).toBe(first);
    const risky = await withUserTx(db, a, (tx) =>
      raiseFieldNeedsYou(
        tx,
        field(app, {
          fieldSignature: 'q_salary',
          intentKey: 'salary_expectation',
          suggestedAnswer: '$200k',
          suggestedFactIds: [factId],
        }),
      ),
    );
    const row = await tdb.pool.query<{
      suggested_answer: string | null;
      fact_ids: string[] | null;
    }>(
      'SELECT suggested_answer, suggested_fact_ids AS fact_ids FROM needs_you_items WHERE id = $1',
      [risky],
    );
    expect(row.rows[0]).toEqual({ suggested_answer: null, fact_ids: null });
  });

  it('lists open items with the job, the options and the facts behind a suggestion', async () => {
    const app = await pausedApp();
    await withUserTx(db, a, (tx) =>
      raiseFieldNeedsYou(
        tx,
        field(app, {
          fieldSignature: 'q_why',
          intentKey: null,
          reason: 'unknown_question',
          questionText: 'Why us?',
          options: ['A', 'B'],
          suggestedAnswer: 'I cut p99 latency by 40%.',
          suggestedFactIds: [factId],
        }),
      ),
    );
    const items = await withUserTx(db, a, (tx) => listOpenNeedsYou(tx));
    const item = items.find((i) => i.applicationId === app && i.questionText === 'Why us?');
    expect(item).toMatchObject({
      kind: 'field',
      reason: 'unknown_question',
      options: ['A', 'B'],
      job: { title: 'Backend Engineer', company: 'Example Payments' },
      suggestion: {
        text: 'I cut p99 latency by 40%.',
        facts: [{ id: factId, text: 'Cut p99 latency by 40%' }],
      },
      canSave: false,
    });
    const notice = items.find((i) => i.intentKey === 'notice_period');
    expect(notice?.canSave).toBe(true);
  });

  it('user B sees none of user A’s items and cannot resolve them', async () => {
    const app = await pausedApp();
    const id = await withUserTx(db, a, (tx) => raiseFieldNeedsYou(tx, field(app)));
    expect(await withUserTx(db, b, (tx) => listOpenNeedsYou(tx))).toEqual([]);
    expect(await withUserTx(db, b, (tx) => needsYouItemExists(tx, id))).toBe(false);
    expect(await withUserTx(db, a, (tx) => needsYouItemExists(tx, id))).toBe(true);
    await expect(
      withUserTx(db, b, (tx) =>
        resolveNeedsYouItem(tx, {
          itemId: id,
          actor: `user:${b}`,
          trace,
          resolution: { action: 'done' },
        }),
      ),
    ).rejects.toBeInstanceOf(NeedsYouConflictError);
  });

  it('answering the last item fills the field and resumes the application (AC 1)', async () => {
    const app = await pausedApp();
    const x = await withUserTx(db, a, (tx) => raiseFieldNeedsYou(tx, field(app)));
    const y = await withUserTx(db, a, (tx) =>
      raiseFieldNeedsYou(tx, field(app, { fieldSignature: 'q_other', intentKey: null })),
    );
    const first = await resolve(x, { action: 'answer', text: 'Two weeks', save: false });
    expect(first).toMatchObject({ kind: 'answered_once', outcome: 'waiting' });
    expect(await stateOf(app)).toBe('needs_you');
    const last = await resolve(y, { action: 'answer', text: 'Yes', save: false });
    expect(last.outcome).toBe('resumed');
    expect(await stateOf(app)).toBe('drafting');
    const ready = await withUserTx(db, a, (tx) => loadReadyAnswers(tx, app));
    expect(ready.map((r) => [r.fieldSignature, r.value])).toEqual([
      ['q_notice', 'Two weeks'],
      ['q_other', 'Yes'],
    ]);
    await expect(resolve(x, { action: 'done' })).rejects.toThrow('already_resolved');
  });

  it('hands the resolution to the waiting workflow instead of transitioning itself', async () => {
    const app = await pausedApp();
    const id = await withUserTx(db, a, (tx) =>
      raiseApplicationNeedsYou(tx, {
        userId: a,
        applicationId: app,
        reason: 'captcha_or_login_wall',
        workflowId: `${randomUUID()}:workflow.submit`,
      }),
    );
    await expect(resolve(id, { action: 'answer', text: 'x', save: false })).rejects.toThrow(
      'wrong_kind',
    );
    const out = await resolve(id, { action: 'done' });
    expect(out.outcome).toBe('resuming');
    expect(await stateOf(app)).toBe('needs_you');
    const msg = await tdb.pool.query<{ topic: string; payload: { resolution: string } }>(
      'SELECT topic, payload FROM outbox WHERE idempotency_key = $1',
      [`needs_you:${id}`],
    );
    expect(msg.rows[0]?.topic).toBe('workflow.needs_you_resolved');
    expect(msg.rows[0]?.payload.resolution).toBe('resolved');
  });

  it('a saved answer records a user-confirmed intent observation (AC 2); S3 is never typed in', async () => {
    const app = await pausedApp();
    const id = await withUserTx(db, a, (tx) => raiseFieldNeedsYou(tx, field(app)));
    const out = await resolve(id, { action: 'answer', text: 'One month', save: true });
    expect(out).toMatchObject({ kind: 'answered_saved', intentKey: 'notice_period' });
    const obs = await tdb.pool.query<{ method: string; ats: string; normalized_text: string }>(
      'SELECT method, ats, normalized_text FROM question_observations WHERE application_id = $1',
      [app],
    );
    expect(obs.rows).toEqual([
      { method: 'user', ats: 'greenhouse', normalized_text: 'what is your notice period' },
    ]);
    const s3 = await withUserTx(db, a, (tx) =>
      raiseFieldNeedsYou(tx, field(app, { fieldSignature: 'q_g', intentKey: 'eeo_gender' })),
    );
    await expect(resolve(s3, { action: 'answer', text: 'x', save: true })).rejects.toThrow(
      'sensitive_answer',
    );
  });

  it('an S3 question refuses a typed answer and stores nothing; done closes it after self-ID', async () => {
    const app = await pausedApp();
    const id = await withUserTx(db, a, (tx) =>
      raiseFieldNeedsYou(
        tx,
        field(app, {
          fieldSignature: 'q_gender',
          intentKey: 'eeo_gender',
          reason: 'option_unmapped',
        }),
      ),
    );
    const view = (await withUserTx(db, a, (tx) => listOpenNeedsYou(tx))).find((i) => i.id === id);
    expect(view).toMatchObject({ sensitive: true, canSave: false });
    for (const save of [false, true])
      await expect(resolve(id, { action: 'answer', text: 'Female', save })).rejects.toThrow(
        'sensitive_answer',
      );
    const answers = await tdb.pool.query(
      "SELECT 1 FROM application_answers WHERE application_id = $1 AND field_signature = 'q_gender'",
      [app],
    );
    expect(answers.rowCount).toBe(0);
    const out = await resolve(id, { action: 'done' });
    expect(out).toMatchObject({ kind: 'done', outcome: 'resumed' });
    const row = await tdb.pool.query<{ resolution: string | null }>(
      'SELECT resolution FROM needs_you_items WHERE id = $1',
      [id],
    );
    expect(row.rows[0]?.resolution).toBeNull();
  });

  it('cannot raise an item on another user’s application', async () => {
    const app = await pausedApp();
    await expect(
      withUserTx(db, b, (tx) => raiseFieldNeedsYou(tx, field(app, { userId: b }))),
    ).rejects.toThrow('not stored');
  });

  it('withdrawing closes every open item and withdraws the application', async () => {
    const app = await pausedApp();
    const x = await withUserTx(db, a, (tx) => raiseFieldNeedsYou(tx, field(app)));
    await withUserTx(db, a, (tx) =>
      raiseFieldNeedsYou(tx, field(app, { fieldSignature: 'q2', intentKey: null })),
    );
    const out = await resolve(x, { action: 'withdraw' });
    expect(out.outcome).toBe('withdrawn');
    expect(await stateOf(app)).toBe('withdrawn');
    const open = await tdb.pool.query(
      'SELECT 1 FROM needs_you_items WHERE application_id = $1 AND resolved_at IS NULL',
      [app],
    );
    expect(open.rowCount).toBe(0);
  });

  it('accepts only the closed kinds and resolution kinds, and a resolution needs a time', async () => {
    const app = await pausedApp();
    const ins = (kind: string, extra = '', vals: unknown[] = []) =>
      sqlCode(
        tdb.pool,
        `INSERT INTO needs_you_items (user_id, application_id, kind${extra}) VALUES ($1, $2, $3${vals.map((_, i) => `, $${String(i + 4)}`).join('')})`,
        [a, app, kind, ...vals],
      );
    expect(await ins('other')).toBe('23514');
    expect(await ins('field')).toBe('23514');
    expect(await ins('application', ', resolution_kind', ['done'])).toBe('23514');
    expect(await ins('application', ', resolution_kind, resolved_at', ['guess', new Date()])).toBe(
      '23514',
    );
  });
});
