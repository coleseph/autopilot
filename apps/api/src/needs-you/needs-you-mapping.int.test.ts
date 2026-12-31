/** T-956 ask once, "say what this question asks", through the needs-you routes on real Postgres 16. Skipped when DATABASE_URL is unset. */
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
import { confirmedMappings } from '@autopilot/intents';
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
  mappingChoices?: { intentKey: string; label: string }[];
}

describe.skipIf(DATABASE_URL === undefined)('T-956 needs-you routes: what a question asks', () => {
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

  beforeAll(async () => {
    tdb = await createTestDatabase();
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

  const asked = {
    family: 'single' as const,
    label: 'Are you legally authorized to work in the United States?',
    options: ['Yes', 'No'],
  };
  const item = async () => {
    const appId = await pausedApp();
    const id = await raise(appId, {
      fieldSignature: 'q_auth',
      intentKey: null,
      reason: 'unknown_question',
      questionText: asked.label,
      normalizedQuestion: asked.label.toLowerCase(),
      askedField: asked,
      // The worker offers what the wording points at; a key the taxonomy lacks is not shown.
      mappingChoices: ['work_authorization', 'gone_intent'],
    });
    return { appId, id };
  };
  const confirmed = () =>
    data.withUserTx(A, async (tx) => [...(await confirmedMappings(tx, [asked])).values()]);

  it('T-956 AC 4: lists the choices in words, takes only an offered one, and remembers it for the same question', async () => {
    const { appId, id } = await item();
    const list = await call(A, 'GET', '/v1/needs-you');
    expect(list.json<{ items: ItemOut[] }>().items.find((i) => i.id === id)).toMatchObject({
      mappingChoices: [{ intentKey: 'work_authorization', label: 'Authorized to work' }],
    });
    const resolve = (body: object) => call(A, 'POST', `/v1/needs-you/${id}/resolve`, body);
    // Not offered, offered but unknown to the taxonomy, missing, or on the wrong action.
    for (const body of [
      { action: 'confirm_mapping', intentKey: 'eeo_gender' },
      { action: 'confirm_mapping', intentKey: 'gone_intent' },
      { action: 'confirm_mapping' },
      { action: 'done', intentKey: 'work_authorization' },
      { action: 'confirm_mapping', intentKey: 'work_authorization', text: 'Yes' },
    ])
      expect((await resolve(body)).statusCode).toBe(400);
    expect(await confirmed()).toEqual([]);
    const other = await call(B, 'POST', `/v1/needs-you/${id}/resolve`, {
      action: 'confirm_mapping',
      intentKey: 'work_authorization',
    });
    expect(other.statusCode).toBe(404);

    const ok = await resolve({ action: 'confirm_mapping', intentKey: 'work_authorization' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ itemId: id, applicationId: appId, resolution: 'done' });
    expect(await confirmed()).toEqual(['work_authorization']);
    // No answer was written anywhere: the mapping only says which saved answer to look for.
    const rows = await tdb.pool.query(
      'SELECT 1 FROM application_answers WHERE application_id = $1',
      [appId],
    );
    expect(rows.rowCount).toBe(0);
  });
});
