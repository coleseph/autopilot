/** T-410 needs-you routes against real Postgres 16: list, resolve, save to the bank, resume, isolation. Skipped when DATABASE_URL is unset. */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { UserKey } from '@autopilot/crypto';
import {
  applyTransition,
  raiseFieldNeedsYou,
  type DataAccess,
  type RaiseFieldItem,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDeps } from '../../test/helpers';
import { MemoryKv } from '@autopilot/kv';
import { createRevealBudget } from '../answers/reveal-budget';
import { createAnswersService } from '../answers/service';
import { buildApp } from '../app';
import type { Database } from '../deps';
import { createNeedsYouService } from './service';

const A = randomUUID();
const B = randomUUID();

interface ItemOut {
  id: string;
  applicationId: string;
  kind: string;
  questionText: string | null;
  canSave: boolean;
}

describe.skipIf(DATABASE_URL === undefined)('T-410 needs-you routes (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;

  const call = (user: string, method: 'GET' | 'POST', url: string, body?: object) =>
    app.inject({
      method,
      url,
      headers: { 'x-test-user': user, 'x-csrf-token': 'csrf-1' },
      ...(body ? { payload: body } : {}),
    });

  const pausedApp = async (): Promise<string> => {
    const r = await tdb.pool.query<{ id: string }>(
      "INSERT INTO applications (user_id, state, lane, ats) VALUES ($1, 'queued', 'one_tap', 'lever') RETURNING id",
      [A],
    );
    const id = r.rows[0]?.id ?? '';
    await data.withUserTx(A, async (tx) => {
      const trace = testTraceOrigin();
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

  const raise = (applicationId: string, over: Partial<RaiseFieldItem> = {}) =>
    data.withUserTx(A, (tx) =>
      raiseFieldNeedsYou(tx, {
        userId: A,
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
      }),
    );

  const stateOf = async (id: string) =>
    (await tdb.pool.query<{ state: string }>('SELECT state FROM applications WHERE id = $1', [id]))
      .rows[0]?.state;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(DATABASE_URL ?? '');
    url.pathname = `/${tdb.name}`;
    data = await loginDataAccess(tdb, 'app');
    for (const [id, n] of [
      [A, 'a'],
      [B, 'b'],
    ] as const) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${n}`,
        `${n}@x.test`,
      ]);
    }
    for (const [key, sens, type] of [
      ['notice_period', 'S1', 'text'],
      ['work_authorization_us', 'S2', 'yes_no'],
      ['eeo_gender', 'S3', 'single_select'],
    ] as const) {
      await tdb.pool.query(
        "INSERT INTO question_intents (key, version, label, risk_class, sensitivity, answer_type) VALUES ($1, 1, $1, 'safe', $2, $3)",
        [key, sens, type],
      );
    }
    const db: Database = {
      withUserTx: (u, fn) => data.withUserTx(u, (tx) => fn(tx)),
      ping: () => Promise.resolve(),
    };
    const key = new UserKey(A, 1, randomBytes(32));
    const answers = createAnswersService({
      db,
      keys: { get: () => Promise.resolve(key) },
      reveals: createRevealBudget(new MemoryKv()),
    });
    app = await buildApp(
      testDeps({
        db,
        answers,
        needsYou: createNeedsYouService({ answers }),
        principals: {
          resolve: (h) =>
            Promise.resolve(
              typeof h['x-test-user'] === 'string'
                ? {
                    userId: h['x-test-user'],
                    audience: 'web' as const,
                    csrfToken: 'csrf-1',
                    authTime: Math.floor(Date.now() / 1000),
                  }
                : null,
            ),
        },
      }),
    );
  });
  afterAll(async () => {
    await app.close();
    await data.close();
    await tdb.drop();
  });

  it('lists the user’s open items, and only theirs', async () => {
    const appId = await pausedApp();
    await raise(appId);
    const res = await call(A, 'GET', '/v1/needs-you');
    expect(res.statusCode, res.body).toBe(200);
    const items = res.json<{ items: ItemOut[] }>().items.filter((i) => i.applicationId === appId);
    expect(items).toMatchObject([
      { kind: 'field', questionText: 'What is your notice period?', canSave: true },
    ]);
    const other = await call(B, 'GET', '/v1/needs-you');
    expect(other.json<{ items: ItemOut[] }>().items).toEqual([]);
  });

  it('saving an answer resumes the application, fills the bank and records an observation (AC 1, AC 2)', async () => {
    const appId = await pausedApp();
    const id = await raise(appId);
    expect(
      (await call(B, 'POST', `/v1/needs-you/${id}/resolve`, { action: 'done' })).statusCode,
    ).toBe(404);
    const res = await call(A, 'POST', `/v1/needs-you/${id}/resolve`, {
      action: 'answer',
      text: 'Two weeks',
      save: true,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({
      itemId: id,
      applicationId: appId,
      resolution: 'answered_saved',
      outcome: 'resumed',
    });
    expect(await stateOf(appId)).toBe('drafting');
    const bank = await tdb.pool.query<{ value: string; source: string }>(
      "SELECT a.value, a.source FROM answers a JOIN question_intents q ON q.id = a.intent_id WHERE a.user_id = $1 AND q.key = 'notice_period'",
      [A],
    );
    expect(bank.rows).toEqual([{ value: 'Two weeks', source: 'user' }]);
    const obs = await tdb.pool.query<{ method: string; ats: string }>(
      'SELECT method, ats FROM question_observations WHERE application_id = $1',
      [appId],
    );
    expect(obs.rows).toEqual([{ method: 'user', ats: 'lever' }]);
    const again = await call(A, 'POST', `/v1/needs-you/${id}/resolve`, { action: 'done' });
    expect(again.statusCode).toBe(409);
  });

  it('a bank write the answers service refuses rolls the whole resolution back', async () => {
    const appId = await pausedApp();
    const id = await raise(appId, { fieldSignature: 'q_auth', intentKey: 'work_authorization_us' });
    const res = await call(A, 'POST', `/v1/needs-you/${id}/resolve`, {
      action: 'answer',
      text: 'maybe',
      save: true,
    });
    expect(res.statusCode).toBe(400);
    expect(await stateOf(appId)).toBe('needs_you');
    const open = await tdb.pool.query(
      'SELECT 1 FROM needs_you_items WHERE id = $1 AND resolved_at IS NULL',
      [id],
    );
    expect(open.rowCount).toBe(1);
  });

  it('rejects an answer without text, text on a non-answer, and any typed S3 answer', async () => {
    const appId = await pausedApp();
    const id = await raise(appId, { fieldSignature: 'q_g', intentKey: 'eeo_gender' });
    const url = `/v1/needs-you/${id}/resolve`;
    expect((await call(A, 'POST', url, { action: 'answer' })).statusCode).toBe(400);
    expect((await call(A, 'POST', url, { action: 'done', text: 'x' })).statusCode).toBe(400);
    for (const save of [true, false]) {
      const s3 = await call(A, 'POST', url, { action: 'answer', text: 'x', save });
      expect(s3.statusCode).toBe(400);
      expect(s3.json<{ error: { details: { code: string }[] } }>().error.details[0]?.code).toBe(
        'sensitive_answer',
      );
    }
    const stored = await tdb.pool.query(
      'SELECT 1 FROM application_answers WHERE application_id = $1',
      [appId],
    );
    expect(stored.rowCount).toBe(0);
    const done = await call(A, 'POST', url, { action: 'done' });
    expect(done.json()).toMatchObject({ resolution: 'done', outcome: 'resumed' });
  });
});
