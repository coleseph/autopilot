/** T-206 answer bank and self-ID against real Postgres 16: encryption at rest, step-up, audit, isolation. Skipped when DATABASE_URL is unset. */
import { randomBytes, randomUUID } from 'node:crypto';
import { UserKey } from '@autopilot/crypto';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { testDeps } from '../../test/helpers';
import { buildApp } from '../app';
import type { Database } from '../deps';
import { MemoryKv } from '@autopilot/kv';
import { createRevealBudget } from './reveal-budget';
import { createAnswersService } from './service';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const A = randomUUID();
const B = randomUUID();
const SELF_ID = [
  'eeo_gender',
  'eeo_race',
  'eeo_hispanic_latino',
  'veteran_status',
  'disability_status',
];

interface AnswerRow {
  id: string;
  value: string | null;
  enc_value: Buffer;
}

describe.skipIf(DATABASE_URL === undefined)('T-206 answer bank (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;
  const keys = new Map<string, UserKey>();
  const keyFor = (u: string): UserKey => {
    let k = keys.get(u);
    if (!k) {
      k = new UserKey(u, 1, randomBytes(32));
      keys.set(u, k);
    }
    return k;
  };

  const call = (
    user: string,
    method: string,
    url: string,
    opts: { body?: object; stepUp?: boolean } = {},
  ) =>
    app.inject({
      method: method as 'GET',
      url,
      headers: {
        'x-test-user': user,
        'x-csrf-token': 'csrf-1',
        ...(opts.stepUp ? { 'x-test-stepup': '1' } : {}),
      },
      ...(opts.body ? { payload: opts.body } : {}),
    });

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
    const intents: [string, string, string, string][] = [
      ...SELF_ID.map((k): [string, string, string, string] => [k, k, 'S3', 'single_select']),
      ['work_authorization_us', 'Authorized to work in the US', 'S2', 'yes_no'],
      ['notice_period', 'Notice period', 'S1', 'text'],
    ];
    for (const [key, label, sens, type] of intents) {
      await tdb.pool.query(
        "INSERT INTO question_intents (key, version, label, risk_class, sensitivity, answer_type) VALUES ($1, 1, $2, 'risky', $3, $4)",
        [key, label, sens, type],
      );
    }
    const db: Database = {
      withUserTx: (u, fn) => data.withUserTx(u, (tx) => fn(tx)),
      ping: () => Promise.resolve(),
    };
    app = await buildApp(
      testDeps({
        db,
        answers: createAnswersService({
          db,
          keys: { get: (u) => Promise.resolve(keyFor(u)) },
          reveals: createRevealBudget(new MemoryKv()),
        }),
        principals: {
          resolve: (h) => {
            const now = Math.floor(Date.now() / 1000);
            return Promise.resolve(
              typeof h['x-test-user'] === 'string'
                ? {
                    userId: h['x-test-user'],
                    audience: 'web' as const,
                    sid: 'sid-answers',
                    csrfToken: 'csrf-1',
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
  });
  afterAll(async () => {
    await app.close();
    await data.close();
    await tdb.drop();
  });

  it('starts incomplete, with every question unanswered and no stored choice in the payload', async () => {
    const res = await call(A, 'GET', '/v1/self-id');
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json<{
      questions: { answered: boolean; options: { id: string }[] }[];
      complete: boolean;
    }>();
    expect(body.complete).toBe(false);
    expect(body.questions.every((q) => !q.answered)).toBe(true);
    expect(body.questions.every((q) => q.options.some((o) => o.id === 'decline'))).toBe(true);
    expect(JSON.stringify(body)).not.toMatch(/selected|default|value/);
  });

  it('stores self-ID answers encrypted, audits the change, and completes once all five are answered', async () => {
    const choices: Record<string, string[]> = {
      eeo_gender: ['female'],
      eeo_race: ['asian', 'white'],
      eeo_hispanic_latino: ['decline'],
      veteran_status: ['not_protected_veteran'],
    };
    for (const [k, c] of Object.entries(choices)) {
      expect((await call(A, 'PUT', `/v1/self-id/${k}`, { body: { choices: c } })).statusCode).toBe(
        200,
      );
    }
    const mid = (await call(A, 'GET', '/v1/self-id')).json<{ complete: boolean }>();
    expect(mid.complete).toBe(false); // disability is still unanswered: onboarding cannot complete
    expect(
      (await call(A, 'PUT', '/v1/self-id/disability_status', { body: { choices: ['decline'] } }))
        .statusCode,
    ).toBe(200);
    expect((await call(A, 'GET', '/v1/self-id')).json<{ complete: boolean }>().complete).toBe(true);

    const { rows } = await tdb.pool.query<AnswerRow>(
      "SELECT a.value, a.enc_value FROM answers a JOIN question_intents i ON i.id = a.intent_id WHERE a.user_id = $1 AND i.key = 'eeo_gender'",
      [A],
    );
    expect(rows[0]?.value).toBeNull();
    const raw = Buffer.from(rows[0]?.enc_value ?? Buffer.alloc(0));
    expect(raw.includes(Buffer.from('female'))).toBe(false);
    const audits = await tdb.pool.query<{ target_type: string }>(
      "SELECT action, target_type FROM audit_events WHERE user_id = $1 AND action = 'self_id.update'",
      [A],
    );
    expect(audits.rowCount).toBe(5);
    expect(audits.rows[0]?.target_type).toBe('answer');
  });

  it('rejects unknown options, declining with others, and an unknown question', async () => {
    expect(
      (await call(A, 'PUT', '/v1/self-id/eeo_gender', { body: { choices: ['x'] } })).statusCode,
    ).toBe(400);
    expect(
      (await call(A, 'PUT', '/v1/self-id/eeo_race', { body: { choices: ['asian', 'decline'] } }))
        .statusCode,
    ).toBe(400);
    expect(
      (await call(A, 'PUT', '/v1/self-id/nope', { body: { choices: ['decline'] } })).statusCode,
    ).toBe(404);
  });

  it('needs step-up to view an S3 answer, and viewing writes an audit event', async () => {
    const denied = await call(A, 'GET', '/v1/self-id/eeo_gender');
    expect(denied.statusCode).toBeGreaterThanOrEqual(401);
    expect(denied.body).not.toMatch(/female/);
    const before = await tdb.pool.query(
      "SELECT 1 FROM audit_events WHERE user_id = $1 AND action = 'answers.s3.view'",
      [A],
    );
    expect(before.rowCount).toBe(0);
    const ok = await call(A, 'GET', '/v1/self-id/eeo_race', { stepUp: true });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json<{ choices: string[] }>().choices).toEqual(['asian', 'white']);
    const after = await tdb.pool.query(
      "SELECT 1 FROM audit_events WHERE user_id = $1 AND action = 'answers.s3.view'",
      [A],
    );
    expect(after.rowCount).toBe(1);
  });

  it("never returns S3 answers from the list, and one user cannot read another's", async () => {
    await call(A, 'PUT', '/v1/answers/work_authorization_us', { body: { value: 'yes' } });
    const list = await call(A, 'GET', '/v1/answers');
    expect(list.statusCode).toBe(200);
    const items = list.json<{ items: { intentKey: string }[] }>().items;
    expect(items.map((i) => i.intentKey)).toEqual(['work_authorization_us']);
    expect(list.body).not.toMatch(/female|asian|eeo_/);
    const other = await call(B, 'GET', '/v1/self-id/eeo_gender', { stepUp: true });
    expect(other.statusCode).toBe(404);
    expect((await call(B, 'GET', '/v1/answers')).json<{ items: unknown[] }>().items).toEqual([]);
  });

  it('refuses S3 intents and invalid values on the standard route', async () => {
    expect(
      (await call(A, 'PUT', '/v1/answers/eeo_gender', { body: { value: 'female' } })).statusCode,
    ).toBe(400);
    expect(
      (await call(A, 'PUT', '/v1/answers/work_authorization_us', { body: { value: 'maybe' } }))
        .statusCode,
    ).toBe(400);
    expect((await call(A, 'PUT', '/v1/answers/ghost', { body: { value: 'x' } })).statusCode).toBe(
      404,
    );
  });

  it('re-encrypts on change and keeps the row, and a ciphertext moved to another row will not decrypt', async () => {
    const q =
      'SELECT a.id, a.enc_value FROM answers a JOIN question_intents i ON i.id = a.intent_id WHERE a.user_id = $1 AND i.key = $2';
    const first = (await tdb.pool.query<AnswerRow>(q, [A, 'eeo_gender'])).rows[0];
    if (!first) throw new Error('missing row');
    await call(A, 'PUT', '/v1/self-id/eeo_gender', { body: { choices: ['male'] } });
    const second = (await tdb.pool.query<AnswerRow>(q, [A, 'eeo_gender'])).rows[0];
    if (!second) throw new Error('missing row');
    expect(second.id).toBe(first.id);
    expect(Buffer.compare(second.enc_value, first.enc_value)).not.toBe(0);
    expect(
      (await call(A, 'GET', '/v1/self-id/eeo_gender', { stepUp: true })).json<{
        choices: string[];
      }>().choices,
    ).toEqual(['male']);

    const other = (await tdb.pool.query<AnswerRow>(q, [A, 'eeo_race'])).rows[0];
    if (!other) throw new Error('missing row');
    await tdb.pool.query('UPDATE answers SET enc_value = $1 WHERE id = $2', [
      other.enc_value,
      second.id,
    ]);
    const swapped = await call(A, 'GET', '/v1/self-id/eeo_gender', { stepUp: true });
    expect(swapped.statusCode).toBeGreaterThanOrEqual(500);
    expect(swapped.body).not.toMatch(/asian|white/);
  });

  it('keeps the ciphertext bound to the right row when two first writes race', async () => {
    const C = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      C,
      'w_c',
      'c@x.test',
    ]);
    const results = await Promise.all(
      ['female', 'male', 'non_binary', 'decline'].map((c) =>
        call(C, 'PUT', '/v1/self-id/eeo_gender', { body: { choices: [c] } }),
      ),
    );
    expect(results.every((r) => r.statusCode === 200)).toBe(true);
    const rows = await tdb.pool.query(
      "SELECT 1 FROM answers a JOIN question_intents i ON i.id = a.intent_id WHERE a.user_id = $1 AND i.key = 'eeo_gender'",
      [C],
    );
    expect(rows.rowCount).toBe(1);
    const read = await call(C, 'GET', '/v1/self-id/eeo_gender', { stepUp: true });
    expect(read.statusCode, read.body).toBe(200);
    expect(read.json<{ choices: string[] }>().choices).toHaveLength(1);
  });
});
