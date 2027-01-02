/**
 * T-846 introduction routes against real Postgres: a request becomes a row and an outbox row that
 * carry ids only, the words are screened before they are stored and a refusal never says which,
 * edits keep the old version, ownership is a 404, audit rows carry no text. Skipped when
 * DATABASE_URL is unset.
 */
import { randomUUID } from 'node:crypto';
import { saveIntroDraft, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDeps } from '../../test/helpers';
import { buildApp } from '../app';
import type { Database } from '../deps';
import { createIntroAnswersService, WORDS_REFUSED } from './service';

const A = randomUUID();
const B = randomUUID();

describe.skipIf(DATABASE_URL === undefined)('T-846 introduction routes (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;
  let fact = '';
  let version = '';

  const call = (user: string, method: string, url: string, body?: object) =>
    app.inject({
      method: method as 'GET',
      url,
      headers: { 'x-test-user': user, 'x-csrf-token': 'csrf-1' },
      ...(body ? { payload: body } : {}),
    });

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app');
    for (const [id, n] of [
      [A, 'a'],
      [B, 'b'],
    ] as const)
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${n}`,
        `${n}@x.test`,
      ]);
    fact =
      (
        await tdb.pool.query<{ id: string }>(
          "INSERT INTO experience_facts (user_id, text, user_verified_at) VALUES ($1, 'Built a queue', now()) RETURNING id",
          [A],
        )
      ).rows[0]?.id ?? '';
    version = (
      await data.withUserTx(A, (tx) =>
        saveIntroDraft(tx, A, {
          kind: 'intro_30',
          profileKey: 'default',
          pieces: [{ text: 'I built a queue.', factIds: [fact] }],
          promptVersion: 'p@1',
        }),
      )
    ).id;
    const db: Database = {
      withUserTx: (u, fn) => data.withUserTx(u, (tx) => fn(tx)),
      ping: () => Promise.resolve(),
    };
    app = await buildApp(
      testDeps({
        db,
        introAnswers: createIntroAnswersService(),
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
    await tdb.drop();
  });

  it('queues a request: ids only in the outbox, an audit row without text', async () => {
    const res = await call(A, 'POST', '/v1/intro-answers/requests', {
      kind: 'gap',
      profileKey: 'default',
      ownWords: ['I took a year out to travel.'],
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ id: string; status: string }>();
    expect(body.status).toBe('queued');
    const out = await tdb.pool.query<{ payload: Record<string, unknown> }>(
      "SELECT payload FROM outbox WHERE topic = 'workflow.intro_answer'",
    );
    expect(Object.keys(out.rows[0]?.payload ?? {}).sort()).toEqual([
      'requestId',
      'trace',
      'userId',
    ]);
    expect(JSON.stringify(out.rows)).not.toContain('travel');
    // Exactly one row per request (W2): two rows would run the model and save a version twice.
    const forRequest = await tdb.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM outbox WHERE topic = 'workflow.intro_answer' AND payload->>'requestId' = $1",
      [body.id],
    );
    expect(forRequest.rows[0]?.n).toBe(1);
    const audit = await tdb.pool.query<{ action: string }>(
      "SELECT action FROM audit_events WHERE action = 'intro.requested'",
    );
    expect(audit.rows).toHaveLength(1);
    const list = await call(A, 'GET', '/v1/intro-answers');
    const view = list.json<{ versions: { id: string }[]; requests: unknown[] }>();
    expect(view.versions.map((v) => v.id)).toEqual([version]);
    expect(JSON.stringify(view.requests)).not.toContain('travel');
  });

  it('refuses words the screen would cut with one fixed sentence', async () => {
    for (const words of ['I was out of work because of my depression.', 'Call 415-555-0199.']) {
      const res = await call(A, 'POST', '/v1/intro-answers/requests', {
        kind: 'gap',
        profileKey: 'default',
        ownWords: [words],
      });
      expect(res.statusCode).toBe(400);
      expect(res.body).toContain(WORDS_REFUSED);
      expect(res.body).not.toContain('depress');
    }
    const stored = await tdb.pool.query(
      "SELECT 1 FROM intro_requests WHERE 'depression' = ANY(own_words)",
    );
    expect(stored.rows).toHaveLength(0);
  });

  it('refuses an edit the screen would cut with the same fixed sentence, and leaves no new version', async () => {
    const before = await tdb.pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM intro_versions WHERE user_id = $1',
      [A],
    );
    const audit = await tdb.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM audit_events WHERE action = 'intro.edited'",
    );
    for (const text of [
      'I build systems. I left because of my depression.',
      'Call me on 415-555-0199.',
    ]) {
      const res = await call(A, 'POST', `/v1/intro-answers/${version}/edit`, { text });
      expect(res.statusCode).toBe(400);
      expect(res.body).toContain(WORDS_REFUSED);
      expect(res.body).not.toContain('depress');
    }
    const after = await tdb.pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM intro_versions WHERE user_id = $1',
      [A],
    );
    expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
    const audit2 = await tdb.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM audit_events WHERE action = 'intro.edited'",
    );
    expect(audit2.rows[0]?.n).toBe(audit.rows[0]?.n);
    const stored = await tdb.pool.query(
      "SELECT 1 FROM intro_versions WHERE spoken_text LIKE '%depression%'",
    );
    expect(stored.rows).toHaveLength(0);
  });

  it('keeps the old version on an edit, and is a 404 for anyone else', async () => {
    const edited = await call(A, 'POST', `/v1/intro-answers/${version}/edit`, {
      text: 'My own wording.',
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json<{ edited: boolean }>().edited).toBe(true);
    const list = await call(A, 'GET', '/v1/intro-answers');
    expect(list.json<{ versions: unknown[] }>().versions).toHaveLength(2);
    expect(
      (await call(B, 'POST', `/v1/intro-answers/${version}/edit`, { text: 'x' })).statusCode,
    ).toBe(404);
    expect((await call(B, 'DELETE', `/v1/intro-answers/${version}`)).statusCode).toBe(404);
    expect((await call(A, 'DELETE', `/v1/intro-answers/${version}`)).statusCode).toBe(200);
  });

  it('dismisses a finished request for its owner only, never one still being written, and audits by id', async () => {
    const made = await call(A, 'POST', '/v1/intro-answers/requests', {
      kind: 'intro_30',
      profileKey: 'dismiss-me',
      ownWords: [],
    });
    const id = made.json<{ id: string }>().id;
    expect((await call(A, 'DELETE', `/v1/intro-answers/requests/${id}`)).statusCode).toBe(404);
    await tdb.pool.query(
      "UPDATE intro_requests SET status = 'failed', own_words = '{}' WHERE id = $1",
      [id],
    );
    expect((await call(B, 'DELETE', `/v1/intro-answers/requests/${id}`)).statusCode).toBe(404);
    expect((await call(A, 'DELETE', `/v1/intro-answers/requests/${id}`)).statusCode).toBe(200);
    const list = await call(A, 'GET', '/v1/intro-answers');
    expect(list.json<{ requests: { id: string }[] }>().requests.map((r) => r.id)).not.toContain(id);
    const audit = await tdb.pool.query<{ reason: string }>(
      "SELECT reason FROM audit_events WHERE action = 'intro.dismissed' AND target_id = $1",
      [id],
    );
    expect(audit.rows).toEqual([{ reason: 'user_request' }]);
  });
});
